/**
 * Unit tests for guided form filling (Part 2b/2c/2d — guidedForm.ts + store).
 *
 * Covers:
 *   1. Full happy path: offer → yes → fill field 1 → fill field 2 (password,
 *      masked) → submit confirmation → yes → executes click.
 *   2. Password masking: inspects the actual message objects passed to
 *      addMessage AND what would be persisted via saveTabHistory — the raw
 *      password value must never appear in either.
 *   3. Cancel ("cancel" / "never mind") mid-session clears formSession and
 *      stops routing further input as field values.
 *   4. Declining the initial offer falls back to the original failure message.
 *   5. Submit phase without a confident candidate: typed target is resolved
 *      by label and clicked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageType } from '../src/shared/messages';

// ── chrome stubs ──────────────────────────────────────────────────────────────

const mockTTS = { speak: vi.fn(), stop: vi.fn() };
const mockTabsQuery = vi.fn();
const mockTabsSendMessage = vi.fn();
const mockSessionSet = vi.fn();
const mockStorage = {
  get: vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
  set: vi.fn((_: unknown, cb?: () => void) => { cb?.(); }),
};

vi.stubGlobal('chrome', {
  tts: mockTTS,
  storage: {
    local: mockStorage,
    session: { get: vi.fn(), set: mockSessionSet, remove: vi.fn() },
  },
  tabs: { query: mockTabsQuery, sendMessage: mockTabsSendMessage },
  runtime: { lastError: null as { message: string } | null },
});

// Import AFTER stubbing chrome
import { useStore, type FormSessionField } from '../src/ui/sidepanel/store';
import {
  offerGuidedForm,
  startGuidedFormSession,
  declineGuidedFormOffer,
  handleFormSessionUtterance,
  confirmSubmitClick,
} from '../src/ui/sidepanel/guidedForm';
import { saveTabHistory } from '../src/ui/sidepanel/hooks/useTabHistory';

const MOCK_TAB_ID = 11;

beforeEach(() => {
  vi.clearAllMocks();
  (chrome.runtime as { lastError: { message: string } | null }).lastError = null;
  useStore.setState({ messages: [], formSession: null, srMode: false });
  mockTabsQuery.mockImplementation((_query: unknown, cb: (tabs: unknown[]) => void) => {
    cb([{ id: MOCK_TAB_ID }]);
  });
});

// Queues one response per chrome.tabs.sendMessage call, in order.
function queueSendMessageResponses(responses: unknown[]) {
  let i = 0;
  mockTabsSendMessage.mockImplementation(
    (_tabId: number, _msg: Record<string, unknown>, cb: (r: unknown) => void) => {
      cb(responses[Math.min(i, responses.length - 1)]);
      i++;
    },
  );
}

const FIELDS: FormSessionField[] = [
  { index: 1, label: 'Email', isPassword: false },
  { index: 2, label: 'Password', isPassword: true },
];

// ── 1 & 5. Full happy path ────────────────────────────────────────────────────

describe('guided form filling — full happy path', () => {
  it('offer → yes → fill both fields → submit confirmation (found candidate) → yes → clicks', async () => {
    offerGuidedForm(FIELDS, "Couldn't complete the signup.");
    const offerMsg = useStore.getState().messages.find((m) => m.role === 'guided-form-offer');
    expect(offerMsg).toBeDefined();
    expect(mockTTS.speak).toHaveBeenCalledWith(
      expect.stringContaining('form with 2 fields'),
      expect.anything(),
    );

    startGuidedFormSession(FIELDS, offerMsg!.id);
    expect(useStore.getState().formSession).toEqual({
      fields: FIELDS,
      currentFieldIndex: 0,
      submitCandidate: undefined,
    });
    // Offer card removed, first-field prompt added instead
    expect(useStore.getState().messages.some((m) => m.role === 'guided-form-offer')).toBe(false);
    // tts.speak() segments multi-sentence text and speaks the first segment
    // first, auto-chaining to the rest (see tts.ts's Part 2 segmentation).
    expect(mockTTS.speak).toHaveBeenLastCalledWith('First field: Email.', expect.anything());

    queueSendMessageResponses([
      { success: true, message: 'Filled' }, // EXECUTE_ACTION input_text index 1
    ]);
    await handleFormSessionUtterance('user@example.com');
    expect(mockTabsSendMessage).toHaveBeenLastCalledWith(
      MOCK_TAB_ID,
      { type: MessageType.EXECUTE_ACTION, tool: 'input_text', params: { index: 1, text: 'user@example.com' } },
      expect.any(Function),
    );
    expect(useStore.getState().formSession?.currentFieldIndex).toBe(1);
    expect(mockTTS.speak).toHaveBeenLastCalledWith('Next field: Password.', expect.anything());

    queueSendMessageResponses([
      { success: true, message: 'Filled' }, // EXECUTE_ACTION input_text index 2 (password)
      { elements: [{ index: 3, tag: 'button', text: 'Create account', role: null, type: null }] }, // EXTRACT_PAGE
    ]);
    await handleFormSessionUtterance('hunter2');
    expect(useStore.getState().formSession?.currentFieldIndex).toBe(2);
    expect(useStore.getState().formSession?.submitCandidate).toEqual({ index: 3, label: 'Create account' });

    const confirmMsg = useStore.getState().messages.find((m) => m.role === 'submit-confirm');
    expect(confirmMsg?.text).toBe("Ready to submit. Should I click 'Create account'?");

    queueSendMessageResponses([
      { success: true, message: 'Clicked Create account' }, // EXECUTE_ACTION click_element index 3
    ]);
    await confirmSubmitClick(confirmMsg!.id);

    expect(useStore.getState().formSession).toBeNull();
    expect(useStore.getState().messages.some((m) => m.role === 'submit-confirm')).toBe(false);
    expect(mockTabsSendMessage).toHaveBeenLastCalledWith(
      MOCK_TAB_ID,
      { type: MessageType.EXECUTE_ACTION, tool: 'click_element', params: { index: 3 } },
      expect.any(Function),
    );
    expect(useStore.getState().messages.at(-1)?.text).toBe('Clicked Create account');
  });
});

// ── 2. Password masking ───────────────────────────────────────────────────────

describe('guided form filling — password masking is a hard requirement', () => {
  it('never puts the raw password value in any store message, or in what would be persisted', async () => {
    startGuidedFormSession(FIELDS, 'nonexistent-offer-id'); // no card to resolve, still sets session fine
    useStore.setState({ formSession: { fields: FIELDS, currentFieldIndex: 1, submitCandidate: undefined } });

    queueSendMessageResponses([
      { success: true, message: 'Filled' }, // EXECUTE_ACTION input_text index 2 (password)
      { elements: [] }, // EXTRACT_PAGE for submit-candidate search
    ]);

    const SECRET = 'hunter2-super-secret';
    await handleFormSessionUtterance(SECRET);

    const messages = useStore.getState().messages;

    // Inspect what actually got passed to addMessage: no message text may
    // contain the raw secret.
    for (const m of messages) {
      expect(m.text).not.toContain(SECRET);
    }

    // The user-turn bubble is masked, and the confirmation never echoes the value.
    expect(messages.some((m) => m.role === 'user' && m.text === '••••••')).toBe(true);
    expect(messages.some((m) => m.text === '✓ Password set.')).toBe(true);

    // Inspect what would actually be persisted via saveTabHistory — the real
    // security boundary, not just what's rendered.
    saveTabHistory(MOCK_TAB_ID, messages);
    expect(mockSessionSet).toHaveBeenCalledTimes(1);
    const persistedPayload = JSON.stringify(mockSessionSet.mock.calls[0][0]);
    expect(persistedPayload).not.toContain(SECRET);
  });

  it('EXECUTE_ACTION is still called with the real value (masking is display/storage-only, not functional)', async () => {
    useStore.setState({ formSession: { fields: FIELDS, currentFieldIndex: 1, submitCandidate: undefined } });
    queueSendMessageResponses([
      { success: true, message: 'Filled' },
      { elements: [] },
    ]);

    await handleFormSessionUtterance('hunter2-super-secret');

    expect(mockTabsSendMessage).toHaveBeenNthCalledWith(
      1,
      MOCK_TAB_ID,
      { type: MessageType.EXECUTE_ACTION, tool: 'input_text', params: { index: 2, text: 'hunter2-super-secret' } },
      expect.any(Function),
    );
  });
});

// ── 3. Cancel mid-session ─────────────────────────────────────────────────────

describe('guided form filling — cancel mid-session', () => {
  it('"cancel" clears formSession and stops routing further input as field values', async () => {
    useStore.setState({ formSession: { fields: FIELDS, currentFieldIndex: 0, submitCandidate: undefined } });

    await handleFormSessionUtterance('cancel');

    expect(useStore.getState().formSession).toBeNull();
    expect(useStore.getState().messages.at(-1)?.text).toBe('Cancelled. Nothing was submitted.');

    const messagesBefore = useStore.getState().messages.length;
    await handleFormSessionUtterance('user@example.com');
    // formSession is null — handleFormSessionUtterance is a no-op now (the
    // real routing guard lives in useLoop.ts's submit(), but the function
    // itself must also refuse to act without a session).
    expect(useStore.getState().messages.length).toBe(messagesBefore);
    expect(mockTabsSendMessage).not.toHaveBeenCalled();
  });

  it('"never mind" is a synonym for cancel', async () => {
    useStore.setState({ formSession: { fields: FIELDS, currentFieldIndex: 0, submitCandidate: undefined } });
    await handleFormSessionUtterance('never mind');
    expect(useStore.getState().formSession).toBeNull();
    expect(useStore.getState().messages.at(-1)?.text).toBe('Cancelled. Nothing was submitted.');
  });

  it('cancelling during the submit-confirmation phase also clears the session', async () => {
    useStore.setState({
      formSession: { fields: FIELDS, currentFieldIndex: 2, submitCandidate: { index: 3, label: 'Submit' } },
    });
    await handleFormSessionUtterance('cancel');
    expect(useStore.getState().formSession).toBeNull();
    expect(mockTabsSendMessage).not.toHaveBeenCalled();
  });
});

// ── 4. Declining the offer ────────────────────────────────────────────────────

describe('guided form filling — declining the offer', () => {
  it('falls back to the original failure message and never starts a session', () => {
    offerGuidedForm(FIELDS, "Couldn't complete the signup. Try rephrasing.");
    const offerMsg = useStore.getState().messages.find((m) => m.role === 'guided-form-offer')!;
    vi.clearAllMocks();

    declineGuidedFormOffer(offerMsg.id);

    expect(useStore.getState().formSession).toBeNull();
    const resolved = useStore.getState().messages.find((m) => m.id === offerMsg.id);
    expect(resolved?.role).toBe('assistant');
    expect(resolved?.text).toBe("Couldn't complete the signup. Try rephrasing.");
    expect(mockTTS.speak).toHaveBeenCalledWith("Couldn't complete the signup.", expect.anything());
  });
});

// ── 5. Submit phase without a confident candidate ─────────────────────────────

describe('guided form filling — submit phase with no confident candidate', () => {
  it('resolves a typed target by label and clicks it', async () => {
    useStore.setState({
      formSession: { fields: FIELDS, currentFieldIndex: 2, submitCandidate: null },
    });

    queueSendMessageResponses([
      { elements: [{ index: 9, tag: 'button', text: 'Finish Signup', role: null, type: null }] }, // EXTRACT_PAGE
      { success: true, message: 'Clicked Finish Signup' }, // EXECUTE_ACTION click_element
    ]);

    await handleFormSessionUtterance('finish signup');

    expect(useStore.getState().formSession).toBeNull();
    expect(mockTabsSendMessage).toHaveBeenLastCalledWith(
      MOCK_TAB_ID,
      { type: MessageType.EXECUTE_ACTION, tool: 'click_element', params: { index: 9 } },
      expect.any(Function),
    );
    expect(useStore.getState().messages.at(-1)?.text).toBe('Clicked Finish Signup');
  });

  it('re-prompts when no matching element is found', async () => {
    useStore.setState({
      formSession: { fields: FIELDS, currentFieldIndex: 2, submitCandidate: null },
    });

    queueSendMessageResponses([
      { elements: [{ index: 9, tag: 'button', text: 'Finish Signup', role: null, type: null }] },
    ]);

    await handleFormSessionUtterance('the purple button');

    expect(useStore.getState().formSession).not.toBeNull();
    expect(useStore.getState().messages.at(-1)?.text).toMatch(/couldn't find an element/i);
  });
});
