import { chatComplete } from './llm';
import { parseAction } from './tools';
import type { AgentAction } from './tools';
import { getSystemPrompt, assembleUserPrompt } from './prompts';
import { answerQuestion, findMatchingHeading, resolveDirectionalScroll } from './qa';
import { findFillableCandidate, isIdenticalRepeat } from './corrections';
import { checkDestructiveGate } from './safety';
import { MessageType } from '../shared/messages';
import type { ChromeMessage } from '../shared/messages';
import { MAX_LOOP_STEPS, SETTLE_DELAY_MS } from '../shared/constants';
import type { AgentStep, ToolResult, IndexedElement, Heading, Segment } from '../shared/types';

// Temporary diagnostic flag — flip to false once fill-selection bugs are resolved.
const DEBUG = true;

// ── Public types ───────────────────────────────────────────────────────────────

export type LoopStatus = 'observing' | 'thinking' | 'acting' | 'done';

export interface LoopCallbacks {
  onStep?: (step: number, action: AgentAction, result: ToolResult) => void;
  onStatus?: (status: LoopStatus) => void;
}

export interface LoopResult {
  success: boolean;
  message: string;
  steps: number;
}

// ── Internal types ─────────────────────────────────────────────────────────────

// Serializable snapshot from EXTRACT_PAGE (no DOM refs)
interface PageDataSnapshot {
  url: string;
  title: string;
  elements: Array<Omit<IndexedElement, 'ref'>>;
  headings: Heading[];
  segments: Segment[];
}

// ── Chrome messaging helpers ───────────────────────────────────────────────────

const waitMs = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

// lastFocusedWindow: true is required for side panel context — the side panel
// may not be considered part of currentWindow, so active tabs can be missed.
function getActiveTabId(): Promise<number> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, tabs => {
      const id = tabs[0]?.id;
      if (id === undefined) {
        reject(new Error('No active web page tab found'));
      } else {
        resolve(id);
      }
    });
  });
}

// Ping the content script; if absent, inject content.js and wait for its
// listener to register. Called once per runLoop invocation, before the loop.
async function ensureContentScript(tabId: number): Promise<void> {
  const isPresent = await new Promise<boolean>(resolve => {
    chrome.tabs.sendMessage(tabId, { type: MessageType.PING }, (response: unknown) => {
      resolve(!chrome.runtime.lastError && (response as { ok?: boolean })?.ok === true);
    });
  });

  if (!isPresent) {
    // Tab was open before extension loaded (or extension was reloaded).
    // Inject programmatically — requires "scripting" permission + host_permissions.
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
    // Brief pause for the listener to register before the first message.
    await waitMs(100);
  }
}

// Send a typed Chrome message to an already-resolved tab. Rejects on runtime error.
function sendToContentTab<T>(tabId: number, message: ChromeMessage): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response: unknown) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError?.message ?? 'Chrome runtime error'));
      } else {
        resolve(response as T);
      }
    });
  });
}

// ── Main ReAct loop ────────────────────────────────────────────────────────────

export async function runLoop(
  task: string,
  callbacks: LoopCallbacks = {},
): Promise<LoopResult> {
  const history: AgentStep[] = [];
  let step = 0;

  // Resolve the active tab and ensure the content script is present before
  // entering the loop. Both checks happen once — not repeated per step.
  let tabId: number;
  try {
    tabId = await getActiveTabId();
    await ensureContentScript(tabId);
  } catch (err) {
    callbacks.onStatus?.('done');
    return { success: false, message: `Setup failed: ${String(err)}`, steps: 0 };
  }

  // Track URL across steps so a navigation-caused URL change terminates the loop.
  // Initialised empty so the first iteration always passes the guard.
  let prevUrl = '';

  while (step < MAX_LOOP_STEPS) {
    // ── 1. Observe: fresh DOM snapshot ────────────────────────────────────────
    callbacks.onStatus?.('observing');
    const pageData = await sendToContentTab<PageDataSnapshot>(tabId, {
      type: MessageType.EXTRACT_PAGE,
    });

    // ── 1a. Navigation sentinel — URL change means a click caused a page load ──
    // The small model rarely emits done after navigation; detect it here instead.
    // prevUrl is '' on the first iteration so this never fires prematurely.
    if (prevUrl && pageData.url !== prevUrl) {
      const label = pageData.title || pageData.url;
      if (DEBUG) {
        console.log(`[ScreenAgent:loop] URL changed ${prevUrl} → ${pageData.url} — task complete`);
      }
      callbacks.onStatus?.('done');
      return { success: true, message: `Navigated to ${label}.`, steps: step };
    }
    prevUrl = pageData.url;

    // ── 2. Think: assemble prompt and call LLM ────────────────────────────────
    callbacks.onStatus?.('thinking');
    const messages = [
      { role: 'system', content: getSystemPrompt() },
      {
        role: 'user',
        // as-cast: elements from Chrome message lack DOM ref; prompts never access ref
        content: assembleUserPrompt({
          task,
          elements: pageData.elements as unknown as IndexedElement[],
          history: history.slice(-MAX_LOOP_STEPS), // bounded; slice(-3) applied in prompt
        }),
      },
    ];
    const llmResponse = await chatComplete(messages);
    const action = parseAction(llmResponse);

    if (DEBUG) {
      console.log(`[ScreenAgent:loop] Step ${step} — tool: "${action.tool}" params:`, action.params);
    }

    // ── 3a. Terminal: Q&A — answered by QA module, not content script ─────────
    if (action.tool === 'answer_question') {
      const answer = await answerQuestion(action.params.question, pageData);
      callbacks.onStep?.(step, action, { success: true, message: answer });
      callbacks.onStatus?.('done');
      return { success: true, message: answer, steps: step };
    }

    // ── 3b. Terminal: navigate_to_section — scroll heading into view ───────────
    if (action.tool === 'navigate_to_section') {
      const target = String(action.params.target ?? '');

      // Directional targets (top/bottom/up/down) route to scroll, not heading search.
      // "go to bottom" should scroll the page, not fail with "section not found".
      const directional = resolveDirectionalScroll(target);
      if (directional !== null) {
        const scrollResult = await sendToContentTab<ToolResult>(tabId, {
          type: MessageType.EXECUTE_ACTION,
          tool: 'scroll',
          params: directional.params,
        });
        const msg = scrollResult.success ? directional.successMessage : scrollResult.message;
        callbacks.onStep?.(step, action, { success: scrollResult.success, message: msg });
        callbacks.onStatus?.('done');
        return { success: scrollResult.success, message: msg, steps: step };
      }

      // Real section navigation: find heading, scroll to it
      const heading = findMatchingHeading(target, pageData.headings);
      let navResult: ToolResult;
      if (heading) {
        const scrolled = await sendToContentTab<ToolResult>(tabId, {
          type: MessageType.SCROLL_TO_ELEMENT,
          xpath: heading.xpath,
          elementId: heading.elementId,
        });
        navResult = scrolled.success
          ? { success: true, message: `Navigated to the "${heading.text}" section.` }
          : scrolled;
      } else {
        navResult = {
          success: false,
          message: `I couldn't find a section called "${target}" on this page.`,
        };
      }
      callbacks.onStep?.(step, action, navResult);
      callbacks.onStatus?.('done');
      return { success: navResult.success, message: navResult.message, steps: step };
    }

    // ── 3c. Terminal: done ─────────────────────────────────────────────────────
    if (action.tool === 'done') {
      callbacks.onStep?.(step, action, {
        success: action.params.success,
        message: action.params.message,
      });
      callbacks.onStatus?.('done');
      return {
        success: action.params.success,
        message: action.params.message,
        steps: step,
      };
    }

    // ── 3c. Guard: block identical repeat of last failed action (CHANGE 4) ────
    // If the model chose the exact same tool+index that just failed, it is stuck
    // in a loop. Short-circuit without re-executing the same bad action.
    if (isIdenticalRepeat(history[history.length - 1], action)) {
      if (DEBUG) {
        console.log(
          `[ScreenAgent:loop] Blocked identical repeat of failed "${action.tool}" ` +
          `index: ${(action.params as Record<string, unknown>).index} — stopping`,
        );
      }
      callbacks.onStatus?.('done');
      return {
        success: false,
        message: `Couldn't complete "${task}" — the model kept choosing "${action.tool}". Try rephrasing.`,
        steps: step,
      };
    }

    // ── 3d. Destructive-label gate — block clicks on dangerous labels unless
    //        the user's utterance explicitly named the destructive word. ─────────
    if (action.tool === 'click_element') {
      const idx = (action.params as Record<string, unknown>).index as number;
      const targetEl = pageData.elements.find(e => e.index === idx);
      if (targetEl) {
        const gate = checkDestructiveGate(targetEl.text, task);
        if (gate.blocked) {
          const word = gate.word!;
          callbacks.onStatus?.('done');
          return {
            success: false,
            message: `I didn't click "${targetEl.text}" because you didn't say "${word}" — say it explicitly to confirm.`,
            steps: step,
          };
        }
      }
    }

    // ── 4. Act: execute DOM action via content script ─────────────────────────
    callbacks.onStatus?.('acting');
    let result = await sendToContentTab<ToolResult>(tabId, {
      type: MessageType.EXECUTE_ACTION,
      tool: action.tool,
      params: action.params as Record<string, unknown>,
    });

    // ── 4a. Auto-correct: wrong index for a fill/search action (CHANGE 3) ─────
    // When the model picks a non-fillable element (button, link, etc.) for a
    // text-entry tool, check if there is exactly one unambiguous text field in
    // the current page snapshot. If so, retry against it silently.
    // Conservative: only fires when a single labeled search field is present, or
    // when there is exactly one fillable field total.
    if (
      !result.success &&
      result.message === 'Element is not a fillable text field' &&
      (action.tool === 'search' || action.tool === 'input_text')
    ) {
      const chosenIndex = (action.params as Record<string, unknown>).index as number;
      const correctedIndex = findFillableCandidate(pageData.elements);

      if (correctedIndex !== null && correctedIndex !== chosenIndex) {
        if (DEBUG) {
          console.log(
            `[ScreenAgent:loop] Auto-correcting fill target: ` +
            `index ${chosenIndex} (not fillable) → index ${correctedIndex}`,
          );
        }
        result = await sendToContentTab<ToolResult>(tabId, {
          type: MessageType.EXECUTE_ACTION,
          tool: action.tool,
          params: { ...action.params as Record<string, unknown>, index: correctedIndex },
        });
        if (DEBUG) {
          console.log(`[ScreenAgent:loop] Correction result:`, result);
        }
      }
    }

    callbacks.onStep?.(step, action, result);
    history.push({ tool: action.tool, params: action.params as Record<string, unknown>, result });

    // Successful search fills + submits, which always navigates.
    // The URL sentinel will catch the navigation on the next iteration, but we
    // can short-circuit here — there is no further action to take after search.
    if (result.success && action.tool === 'search') {
      callbacks.onStatus?.('done');
      return { success: true, message: result.message, steps: step };
    }
    // NOTE: successful click_element does NOT terminate here — a click may open
    // a dropdown or sub-menu that requires a second click. The URL sentinel above
    // (step 1a) handles the case where a click caused a full page navigation.

    // ── 5. Detect two consecutive failures ────────────────────────────────────
    if (!result.success && step > 0) {
      const prevStep = history[history.length - 2];
      if (prevStep && !prevStep.result.success) {
        callbacks.onStatus?.('done');
        return { success: false, message: `Stuck: ${result.message}`, steps: step };
      }
    }

    // ── 6. Settle: let the DOM re-render before next observation ──────────────
    await waitMs(SETTLE_DELAY_MS);
    step++;
  }

  callbacks.onStatus?.('done');
  return {
    success: false,
    message: 'Reached maximum steps without completing',
    steps: step,
  };
}
