// Guided form filling — field-by-field session that runs after the ReAct loop
// fails twice in a row on fill attempts (see loop.ts's suggestGuidedForm) and
// the user accepts the offer. Bypasses the LLM entirely: every field's target
// index is already known from the page snapshot the loop captured, so this
// module talks to the content script directly via EXECUTE_ACTION.
//
// Hard requirement: a password field's real value must never reach a
// persisted ChatMessage. Masking happens at the point the message object is
// built (fillCurrentField below) — there is no path from the raw value to
// addMessage/saveTabHistory for password fields.

import { useStore } from './store';
import type { FormSession, FormSessionField } from './store';
import * as tts from './tts';
import { writePolite, writeAssertive } from './hooks/useAnnounce';
import { getActiveTabId, sendToTab } from './chromeTab';
import { MessageType } from '../../shared/messages';
import type { ToolResult } from '../../shared/types';
import type { SerializedElement } from '../../agent/corrections';
import { logEntry } from './researchLog';

// Per-step prompts/confirmations use the same always-heard-but-non-interrupting
// channel as voiceCommands.ts/goBackCommand.ts (writePolite + tts unless SR
// mode). announceResult (below) uses the assertive/tts split instead, matching
// useLoop.ts's normal task-completion channel — reserved for the final
// submit-click result, which behaves like an ordinary task outcome.
function say(text: string, srMode: boolean): void {
  writePolite(text);
  if (!srMode) tts.speak(text);
}

// Mirrors the addMessage + result-channel pattern useLoop.ts uses at the end
// of a normal task run, so guided-form completions announce identically to
// ordinary task completions.
function announceResult(text: string, srMode: boolean): void {
  useStore.getState().addMessage({ role: 'assistant', text });
  if (srMode) writeAssertive(text);
  else tts.speak(text);
}

export function fieldPromptText(field: FormSessionField, isFirst: boolean): string {
  const lead = isFirst ? 'First field' : 'Next field';
  return `${lead}: ${field.label}. What should I enter?`;
}

// ── Offer card (2b) ────────────────────────────────────────────────────────

export function offerGuidedForm(fields: FormSessionField[], fallbackMessage: string): void {
  const { addMessage, srMode } = useStore.getState();
  const text = `This looks like a form with ${fields.length} field${fields.length === 1 ? '' : 's'}. Want me to walk through it one at a time?`;
  addMessage({ role: 'guided-form-offer', text, guidedFormOffer: { fields, fallbackMessage } });
  say(text, srMode);
}

export function startGuidedFormSession(fields: FormSessionField[], offerMsgId: string): void {
  const session: FormSession = { fields, currentFieldIndex: 0, submitCandidate: undefined };
  useStore.getState().setFormSession(session);
  useStore.getState().resolveGuidedFormOffer(offerMsgId, 'accepted');
  void logEntry({ type: 'confirmation', promptType: 'guided_form_offer', response: 'yes' });

  const { addMessage, srMode } = useStore.getState();
  const prompt = fieldPromptText(fields[0], true);
  addMessage({ role: 'assistant', text: prompt });
  say(prompt, srMode);
}

export function declineGuidedFormOffer(offerMsgId: string): void {
  const { messages, srMode } = useStore.getState();
  const offer = messages.find((m) => m.id === offerMsgId);
  const fallback = offer?.guidedFormOffer?.fallbackMessage ?? "I couldn't complete that.";
  useStore.getState().resolveGuidedFormOffer(offerMsgId, 'declined');
  void logEntry({ type: 'confirmation', promptType: 'guided_form_offer', response: 'no' });
  say(fallback, srMode);
}

// ── Submit-target heuristics ───────────────────────────────────────────────

const SUBMIT_WORDS = /\b(submit|sign[\s-]?up|sign[\s-]?in|log[\s-]?in|continue|create account|register)\b/i;

export function findSubmitCandidate(elements: SerializedElement[]): { index: number; label: string } | null {
  const candidate = elements.find((el) => SUBMIT_WORDS.test(el.text));
  return candidate ? { index: candidate.index, label: candidate.text } : null;
}

// Best-effort label match for resolving a user-named submit target when no
// confident heuristic guess was found. Not a general fuzzy matcher — a simple
// case-insensitive substring check, consistent with findFillableCandidate's
// conservative style in corrections.ts.
export function findElementByLabel(
  elements: SerializedElement[],
  query: string,
): { index: number; label: string } | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const match = elements.find((el) => {
    const label = el.text.trim().toLowerCase();
    return label.length > 0 && (label.includes(q) || q.includes(label));
  });
  return match ? { index: match.index, label: match.text } : null;
}

// ── Session entry point — called from useLoop.ts's submit() while a session
//    is active, instead of the normal task path ──────────────────────────────

export async function handleFormSessionUtterance(utterance: string): Promise<void> {
  const { formSession, srMode, addMessage } = useStore.getState();
  if (!formSession) return;

  const trimmed = utterance.trim().toLowerCase().replace(/[.,!?]+$/, '');
  if (trimmed === 'cancel' || trimmed === 'never mind') {
    useStore.getState().setFormSession(null);
    addMessage({ role: 'assistant', text: 'Cancelled. Nothing was submitted.' });
    void logEntry({ type: 'confirmation', promptType: 'form_field_confirm', response: 'cancelled' });
    say('Cancelled. Nothing was submitted.', srMode);
    return;
  }

  const inSubmitPhase = formSession.currentFieldIndex >= formSession.fields.length;
  if (inSubmitPhase) {
    await handleSubmitTargetUtterance(utterance, formSession);
    return;
  }

  await fillCurrentField(utterance, formSession);
}

async function fillCurrentField(value: string, session: FormSession): Promise<void> {
  const { addMessage, srMode } = useStore.getState();
  const field = session.fields[session.currentFieldIndex];

  // Mask at the source: for password fields, the raw value is never wrapped
  // in a ChatMessage, so there is no path for it to reach chat history.
  addMessage({ role: 'user', text: field.isPassword ? '••••••' : value });

  let tabId: number;
  try {
    tabId = await getActiveTabId();
  } catch {
    const msg = `I lost track of the page. ${fieldPromptText(field, false)}`;
    addMessage({ role: 'assistant', text: msg });
    say(msg, srMode);
    return;
  }

  const result = await sendToTab<ToolResult>(tabId, {
    type: MessageType.EXECUTE_ACTION,
    tool: 'input_text',
    params: { index: field.index, text: value },
  });

  if (!result.success) {
    const failMsg = `Could not fill ${field.label}: ${result.message}`;
    addMessage({ role: 'assistant', text: failMsg });
    say(failMsg, srMode);
    const prompt = fieldPromptText(field, false);
    addMessage({ role: 'assistant', text: prompt });
    say(prompt, srMode);
    return; // do not advance — give the user a chance to retry
  }

  const confirmation = field.isPassword ? '✓ Password set.' : `✓ Filled: ${value}`;
  addMessage({ role: 'assistant', text: confirmation });
  say(confirmation, srMode);

  const nextIndex = session.currentFieldIndex + 1;
  if (nextIndex < session.fields.length) {
    useStore.getState().setFormSession({ ...session, currentFieldIndex: nextIndex });
    const prompt = fieldPromptText(session.fields[nextIndex], false);
    addMessage({ role: 'assistant', text: prompt });
    say(prompt, srMode);
    return;
  }

  useStore.getState().setFormSession({ ...session, currentFieldIndex: nextIndex });
  await beginSubmitConfirmation(tabId);
}

async function beginSubmitConfirmation(tabId: number): Promise<void> {
  const { addMessage, srMode, formSession } = useStore.getState();
  if (!formSession) return;

  let elements: SerializedElement[] = [];
  try {
    const pageData = await sendToTab<{ elements: SerializedElement[] }>(tabId, { type: MessageType.EXTRACT_PAGE });
    elements = pageData.elements ?? [];
  } catch {
    // Honest degradation — fall through and ask directly rather than
    // guessing off a page snapshot we couldn't actually get.
  }

  const candidate = findSubmitCandidate(elements);
  if (candidate) {
    useStore.getState().setFormSession({ ...formSession, submitCandidate: candidate });
    const text = `Ready to submit. Should I click '${candidate.label}'?`;
    addMessage({ role: 'submit-confirm', text, submitConfirm: { candidateLabel: candidate.label } });
    say(text, srMode);
  } else {
    useStore.getState().setFormSession({ ...formSession, submitCandidate: null });
    const msg = 'All fields are filled. What should I click to submit?';
    addMessage({ role: 'assistant', text: msg });
    say(msg, srMode);
  }
}

async function handleSubmitTargetUtterance(utterance: string, session: FormSession): Promise<void> {
  const { addMessage, srMode } = useStore.getState();
  // A confirmation card is already showing (or none has been searched for
  // yet) — free-text only resolves the target when we explicitly asked for one.
  if (session.submitCandidate !== null) return;

  let tabId: number;
  try {
    tabId = await getActiveTabId();
  } catch {
    const msg = 'I lost track of the page. What should I click to submit?';
    addMessage({ role: 'assistant', text: msg });
    say(msg, srMode);
    return;
  }

  let elements: SerializedElement[] = [];
  try {
    const pageData = await sendToTab<{ elements: SerializedElement[] }>(tabId, { type: MessageType.EXTRACT_PAGE });
    elements = pageData.elements ?? [];
  } catch {
    // fall through with no elements — findElementByLabel will simply not match
  }

  const match = findElementByLabel(elements, utterance);
  if (!match) {
    const msg = `I couldn't find an element called "${utterance}". What should I click to submit?`;
    addMessage({ role: 'assistant', text: msg });
    say(msg, srMode);
    return;
  }

  useStore.getState().setFormSession(null);
  const result = await sendToTab<ToolResult>(tabId, {
    type: MessageType.EXECUTE_ACTION,
    tool: 'click_element',
    params: { index: match.index },
  });
  announceResult(result.message, srMode);
}

// ── Submit-confirm card (2d) — Yes/No handlers called directly from Chat.tsx ──

export async function confirmSubmitClick(msgId: string): Promise<void> {
  const { formSession, srMode } = useStore.getState();
  if (!formSession?.submitCandidate) return;
  const { index } = formSession.submitCandidate;

  useStore.getState().setFormSession(null);
  useStore.setState((s) => ({ messages: s.messages.filter((m) => m.id !== msgId) }));
  void logEntry({ type: 'confirmation', promptType: 'submit_confirm', response: 'yes' });

  let tabId: number;
  try {
    tabId = await getActiveTabId();
  } catch {
    announceResult("I couldn't find the page to submit on.", srMode);
    return;
  }

  const result = await sendToTab<ToolResult>(tabId, {
    type: MessageType.EXECUTE_ACTION,
    tool: 'click_element',
    params: { index },
  });
  announceResult(result.message, srMode);
}
