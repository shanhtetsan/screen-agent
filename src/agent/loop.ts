import { chatComplete } from './llm';
import { parseAction } from './tools';
import type { AgentAction } from './tools';
import { getSystemPrompt, assembleUserPrompt } from './prompts';
import { answerQuestion, findMatchingHeading, resolveDirectionalScroll } from './qa';
import { findFillableCandidate, getFillableFields, isIdenticalRepeat, isUnproductiveRepeat } from './corrections';
import type { FillableField } from './corrections';
import { checkDestructiveGate } from './safety';
import { MessageType } from '../shared/messages';
import type { ChromeMessage } from '../shared/messages';
import { MAX_LOOP_STEPS, SETTLE_DELAY_MS } from '../shared/constants';
import type { AgentStep, ToolResult, IndexedElement, Heading, Segment } from '../shared/types';

// Temporary diagnostic flag — flip to false once fill-selection bugs are resolved.
const DEBUG = true;

// ── Trace label derivation ─────────────────────────────────────────────────────
// Produces a human-readable label for each completed ReAct step.
// Called after historyParams is enriched with _clickLabel, so element text is available.

function makeTraceLabel(tool: string, params: Record<string, unknown>, result: ToolResult): string {
  switch (tool) {
    case 'click_element': {
      const label = String(params._clickLabel ?? `element ${params.index ?? ''}`).trim();
      return result.success ? `Clicked ${label}` : `Could not click ${label}`;
    }
    case 'input_text':
      return result.success ? 'Typed in field' : 'Could not type in field';
    case 'search': {
      const q = String(params.query ?? '');
      const short = q.length > 28 ? q.slice(0, 28) + '…' : q;
      return result.success ? `Searched for "${short}"` : 'Search failed';
    }
    case 'scroll':
      return params.down ? 'Scrolled down' : 'Scrolled up';
    default:
      return result.success ? tool : `${tool} failed`;
  }
}

// ── Diagnostic helpers (active when DEBUG=true) ────────────────────────────────
// Answers five specific questions about the "go to grades" / multi-step-nav
// failure mode. Each log line is prefixed with [diag:QN] for easy grepping.

function diagLog(step: number, q: string, ...args: unknown[]): void {
  if (DEBUG) console.log(`[ScreenAgent:diag:${q}] step=${step}`, ...args);
}

// ── Public types ───────────────────────────────────────────────────────────────

export type LoopStatus = 'observing' | 'thinking' | 'acting' | 'done';

export interface LoopCallbacks {
  onStep?: (step: number, action: AgentAction, result: ToolResult) => void;
  onStatus?: (status: LoopStatus) => void;
  // speakAloud: false marks a trace step whose label is about to be immediately
  // superseded by a fuller spoken result (answer_question's answer,
  // navigate_to_section's success/failure message) — useLoop.ts still records
  // it in the visible trace and announces it via aria-live, but skips the
  // tts.speak() call so it isn't cut off mid-word by the very next tts.speak()
  // a tick later. Omitted (or true) for ordinary in-progress steps (clicks,
  // typing, scrolling), which have no following spoken announcement of their own.
  onTraceStep?: (step: { label: string; status: 'done' | 'error'; speakAloud?: boolean }) => void;
}

export interface LoopResult {
  success: boolean;
  message: string;
  steps: number;
  // Set when the loop exited because the user issued a "stop" voice/text command
  // mid-task (see voiceCommands.ts), rather than reaching a normal terminal
  // condition. useLoop.ts uses this to suppress the usual result announcement —
  // the "Stopped." confirmation is the only thing that should be heard.
  cancelled?: boolean;
  // Set when the loop failed on two consecutive search/input_text attempts AND
  // the page has 2+ fillable fields — useLoop.ts offers guided field-by-field
  // filling instead of just reporting the flat failure in `message`.
  suggestGuidedForm?: { fields: FillableField[] };
  // Only set (and only ever non-null) for a completed answer_question step —
  // see qa.ts's answerQuestion for exactly when this is non-null (a heading
  // match narrowed to exactly one segment) versus null (every other path).
  // Not present at all for any other tool.
  source?: Segment | null;
}

// ── Cancellation ───────────────────────────────────────────────────────────────
// Module-level flag rather than a parameter: the "stop" command fires from
// voiceCommands.ts against a runLoop() call already in flight, so there is no
// reference to pass a cancellation token through. Checked at the top of every
// iteration and again right after the LLM responds — the two points where a
// step can be waiting a noticeable amount of time.

let cancelRequested = false;

export function requestLoopCancel(): void {
  cancelRequested = true;
}

// Exported only for test isolation between cases that call requestLoopCancel().
export function _resetLoopCancel(): void {
  cancelRequested = false;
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

  // Q3 settle-timing: track when the last action finished so we can measure
  // the gap between action-end and the start of the next EXTRACT_PAGE.
  let lastActionEndMs = 0;

  // Resolve the active tab and ensure the content script is present before
  // entering the loop. Both checks happen once — not repeated per step.
  let tabId: number;
  try {
    tabId = await getActiveTabId();
    await ensureContentScript(tabId);
  } catch (err) {
    callbacks.onStatus?.('done');
    console.log('[ScreenAgent:loop] Setup failed:', err);
    return {
      success: false,
      message: `I couldn't start on this page (${String((err as Error)?.message ?? err)}). Try reloading the page and asking again.`,
      steps: 0,
    };
  }

  // Track URL across steps so a navigation-caused URL change terminates the loop.
  // Initialised empty so the first iteration always passes the guard.
  let prevUrl = '';

  while (step < MAX_LOOP_STEPS) {
    // ── 0. Cancellation checkpoint — "stop" issued while this loop is running ──
    if (cancelRequested) {
      cancelRequested = false;
      callbacks.onStatus?.('done');
      return { success: false, message: 'Stopped by user.', steps: step, cancelled: true };
    }

    // ── 1. Observe: fresh DOM snapshot ────────────────────────────────────────
    callbacks.onStatus?.('observing');
    let pageData: PageDataSnapshot;
    try {
      pageData = await sendToContentTab<PageDataSnapshot>(tabId, {
        type: MessageType.EXTRACT_PAGE,
      });
    } catch (err) {
      // Page is navigating (loading new content). The prior click caused this.
      // (search doesn't need a branch here — a successful search always
      // short-circuits and returns before any subsequent EXTRACT_PAGE call;
      // see the comment at the search short-circuit below. If that short-circuit
      // is ever removed, reassess whether this gate needs a search branch too.)
      const errText = String(err).toLowerCase();
      const isChannelClosed =
        errText.includes('receiving end does not exist') ||
        errText.includes('message port closed') ||
        errText.includes('port closed');
      if (isChannelClosed) {
        const lastStep = history[history.length - 1];
        if (lastStep?.tool === 'click_element' && lastStep.result.success) {
          const label = String(lastStep.params._clickLabel ?? 'element');
          if (DEBUG) console.log(`[ScreenAgent:loop] EXTRACT_PAGE channel closed after click "${label}" — treating as navigation success`);
          callbacks.onStatus?.('done');
          return { success: true, message: `Opened ${label}.`, steps: step };
        }
      }
      throw err;
    }

    // ── Q3: Settle timing — how long between last action-end and this extraction?
    if (DEBUG && lastActionEndMs > 0) {
      diagLog(step, 'Q3', `settle gap since last action-end: ${Date.now() - lastActionEndMs}ms`
        + ` (loop SETTLE_DELAY_MS=${SETTLE_DELAY_MS} + prior click internal 200ms)`);
    }

    // ── Q1: Does "Grades" (or the dropdown target) appear in this step's list?
    if (DEBUG) {
      const labels = pageData.elements.map(e => `[${e.index}]"${e.text}"`);
      diagLog(step, 'Q1', `element list (${pageData.elements.length} total):`, labels.join(' | '));
      // Search for any element whose label contains "grades" (case-insensitive)
      const gradesEl = pageData.elements.find(e => /grades/i.test(e.text));
      diagLog(step, 'Q1', gradesEl
        ? `"Grades" FOUND at index=${gradesEl.index} tag=<${gradesEl.tag}> label="${gradesEl.text}"`
        : '"Grades" NOT in element list this step');
    }

    // ── 1a. Navigation sentinel — URL change means a click caused a page load ──
    // The small model rarely emits done after navigation; detect it here instead.
    // prevUrl is '' on the first iteration so this never fires prematurely.
    // Compared with the hash stripped: same-page anchor jumps (Wikipedia TOC
    // links, footnote references, "#Section" links) only change location.hash
    // without reloading the document, so they must not be mistaken for a real
    // navigation that ends the task.
    const stripHash = (u: string): string => u.split('#')[0];
    if (prevUrl && stripHash(pageData.url) !== stripHash(prevUrl)) {
      const label = pageData.title || pageData.url;
      if (DEBUG) {
        console.log(`[ScreenAgent:loop] URL changed ${prevUrl} → ${pageData.url} — task complete`);
      }
      callbacks.onStatus?.('done');
      return { success: true, message: `Navigated to ${label}.`, steps: step };
    } else if (DEBUG && prevUrl && pageData.url !== prevUrl) {
      console.log(`[ScreenAgent:loop] URL hash changed ${prevUrl} → ${pageData.url} — same-page anchor, not treated as navigation`);
    }
    prevUrl = pageData.url;

    // ── Q4: What history/context does the model see this step?
    if (DEBUG) {
      const histSlice = history.slice(-MAX_LOOP_STEPS);
      if (histSlice.length === 0) {
        diagLog(step, 'Q4', 'no history (first step)');
      } else {
        const histSummary = histSlice.map((h, i) =>
          `  step${i + 1}: tool="${h.tool}" index=${(h.params as Record<string, unknown>).index ?? '—'}`
          + ` success=${h.result.success} msg="${h.result.message}"`
        ).join('\n');
        diagLog(step, 'Q4', `history slice sent to model (${histSlice.length} entries):\n${histSummary}`);
      }
    }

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
    const llmResponse = await chatComplete(messages, 'action');
    console.log('[ScreenAgent] RAW LLM OUTPUT step', step, ':', JSON.stringify(llmResponse));
    const action = parseAction(llmResponse);

    // ── 0b. Cancellation checkpoint — between think and act ───────────────────
    // The LLM call above can take a noticeable amount of time on-device; check
    // again here so "stop" doesn't have to wait for a DOM action to also complete.
    if (cancelRequested) {
      cancelRequested = false;
      callbacks.onStatus?.('done');
      return { success: false, message: 'Stopped by user.', steps: step, cancelled: true };
    }

    if (DEBUG) {
      console.log(`[ScreenAgent:loop] Step ${step} — tool: "${action.tool}" params:`, action.params);
    }

    // ── Q2: What did the model choose? Log tool + index + resolved label.
    if (DEBUG) {
      const chosenIdx = (action.params as Record<string, unknown>).index as number | undefined;
      const resolvedEl = chosenIdx !== undefined
        ? pageData.elements.find(e => e.index === chosenIdx)
        : undefined;
      diagLog(step, 'Q2',
        `model chose tool="${action.tool}"`,
        chosenIdx !== undefined ? `index=${chosenIdx}` : '',
        resolvedEl ? `label="${resolvedEl.text}" tag=<${resolvedEl.tag}>` : '(index not in element list)',
      );
    }

    // ── Q5: Repeat-guard analysis — is it index-based and does "success" blind it?
    if (DEBUG) {
      const last = history[history.length - 1];
      if (!last) {
        diagLog(step, 'Q5', 'guard: N/A (no prior step)');
      } else {
        const lastIdx = typeof last.params.index === 'number' ? last.params.index : undefined;
        const curIdx = (action.params as Record<string, unknown>).index as number | undefined;
        const sameIdx = lastIdx !== undefined && curIdx !== undefined && lastIdx === curIdx;
        const sameTool = last.tool === action.tool;
        const lastFailed = !last.result.success;
        diagLog(step, 'Q5',
          `guard check: lastTool="${last.tool}" lastIdx=${lastIdx} lastSuccess=${last.result.success}`,
          `| curTool="${action.tool}" curIdx=${curIdx}`,
          `| sameTool=${sameTool} sameIdx=${sameIdx} lastFailed=${lastFailed}`,
          `| guard FIRES=${sameTool && sameIdx && lastFailed}`,
          lastFailed ? '' : '← guard SKIPPED because last action SUCCEEDED (only fires on failures)',
        );
      }
    }

    // ── 3a. Terminal: Q&A — answered by QA module, not content script ─────────
    if (action.tool === 'answer_question') {
      const { answer, source } = await answerQuestion(action.params.question, pageData);
      // speakAloud: false — the answer itself is spoken immediately after this
      // (see useLoop.ts), which would otherwise stop() this label mid-word.
      callbacks.onTraceStep?.({ label: 'Found answer', status: 'done', speakAloud: false });
      callbacks.onStep?.(step, action, { success: true, message: answer });
      callbacks.onStatus?.('done');
      return { success: true, message: answer, source, steps: step };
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
      const navTraceLabel = navResult.success
        ? `Navigated to "${target}"`
        : `Could not find "${target}"`;
      // speakAloud: false — navResult.message is spoken immediately after this
      // (see useLoop.ts), which would otherwise stop() this label mid-word.
      callbacks.onTraceStep?.({ label: navTraceLabel, status: navResult.success ? 'done' : 'error', speakAloud: false });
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

    // ── 3c². Guard: block unproductive click repeats (label-based, success-agnostic)
    // Catches: same-label back-to-back (A→A).
    // Uses _clickLabel stored in history params — stable across index renumbering.
    if (isUnproductiveRepeat(history, action, pageData.elements)) {
      const idx = (action.params as Record<string, unknown>).index as number | undefined;
      const blockedLabel = idx !== undefined
        ? (pageData.elements.find(e => e.index === idx)?.text ?? action.tool)
        : action.tool;
      if (DEBUG) {
        console.log(
          `[ScreenAgent:loop] Blocked unproductive repeat: "${blockedLabel}" appeared in recent history — stopping`,
        );
      }

      // If the last SUCCESSFUL click's label appears in the task text, the guard
      // fired because the model tried to re-click a target it had already reached
      // (e.g. Grades page loaded, Grades nav-link still visible, model picks it again).
      // That means the goal was already achieved — report success, not failure.
      const lastStep = history[history.length - 1];
      const lastClickLabel = String(lastStep?.params._clickLabel ?? '');
      const targetReached =
        lastStep?.tool === 'click_element' &&
        lastStep.result.success &&
        lastClickLabel.length > 0 &&
        task.toLowerCase().includes(lastClickLabel.toLowerCase());

      callbacks.onStatus?.('done');
      return targetReached
        ? { success: true, message: `Opened ${lastClickLabel}.`, steps: step }
        : {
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
    let result: ToolResult;
    try {
      result = await sendToContentTab<ToolResult>(tabId, {
        type: MessageType.EXECUTE_ACTION,
        tool: action.tool,
        params: action.params as Record<string, unknown>,
      });
    } catch (err) {
      // When a click or search causes a full page navigation, Chrome closes
      // the message channel before the content script can respond (search's
      // requestSubmit()/Enter-key path navigates just like a click). Detect
      // this by the error text and treat it as a success, not a hard error.
      const errText = String(err).toLowerCase();
      const isChannelClosed =
        errText.includes('receiving end does not exist') ||
        errText.includes('message port closed') ||
        errText.includes('port closed');
      if (isChannelClosed && action.tool === 'click_element') {
        const clickIdx = (action.params as Record<string, unknown>).index as number | undefined;
        const clickedEl = clickIdx !== undefined
          ? pageData.elements.find(e => e.index === clickIdx)
          : undefined;
        const openedLabel = clickedEl?.text || 'element';
        if (DEBUG) {
          console.log(`[ScreenAgent:loop] Channel closed on click "${openedLabel}" — treating as navigation success`);
        }
        callbacks.onStatus?.('done');
        return { success: true, message: `Opened ${openedLabel}.`, steps: step };
      }
      if (isChannelClosed && action.tool === 'search') {
        const query = String((action.params as Record<string, unknown>).query ?? '');
        if (DEBUG) {
          console.log(`[ScreenAgent:loop] Channel closed on search "${query}" — treating as navigation success`);
        }
        callbacks.onStatus?.('done');
        return { success: true, message: `Searched for "${query}".`, steps: step };
      }
      // Genuinely unexpected failure (not a navigation-caused channel close).
      // Log the actual cause here — the generic catch in useLoop.ts cannot
      // tell a real bug apart from a navigation race unless we're explicit.
      console.log(`[ScreenAgent:loop] EXECUTE_ACTION failed for tool="${action.tool}" (not a channel-close/navigation case):`, err);
      throw err;
    }

    if (DEBUG && action.tool === 'click_element') {
      console.log(`[ScreenAgent:loop] click_element completed without channel close — url unchanged so far: "${pageData.url}"`);
    }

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

    // Q3: stamp when this action finished (before the settle delay).
    lastActionEndMs = Date.now();

    callbacks.onStep?.(step, action, result);

    // Enrich click params with _clickLabel so isUnproductiveRepeat can compare labels
    // across re-extractions where indices change but element text stays stable.
    const historyParams: Record<string, unknown> = { ...action.params as Record<string, unknown> };
    if (action.tool === 'click_element') {
      const clickIdx = historyParams.index as number | undefined;
      const clickedEl = clickIdx !== undefined ? pageData.elements.find(e => e.index === clickIdx) : undefined;
      if (clickedEl) historyParams._clickLabel = clickedEl.text;
    }

    // Emit trace step AFTER enriching params so _clickLabel is available for labels.
    callbacks.onTraceStep?.({
      label: makeTraceLabel(action.tool, historyParams, result),
      status: result.success ? 'done' : 'error',
    });

    history.push({ tool: action.tool, params: historyParams, result });

    // Successful search fills + submits, which always navigates.
    // The URL sentinel will catch the navigation on the next iteration, but we
    // can short-circuit here — there is no further action to take after search.
    // This is also why the EXTRACT_PAGE catch above doesn't need a 'search'
    // branch: a successful search always returns here, before any subsequent
    // EXTRACT_PAGE call could ever hit that gate. If this short-circuit is
    // ever removed, reassess whether that gate needs widening too.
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
        const flatFailure: LoopResult = {
          success: false,
          message: `I couldn't complete "${task}". ${result.message} Try rephrasing the request or breaking it into smaller steps.`,
          steps: step,
        };

        // Narrow, additive branch: both failed steps were fill attempts AND the
        // page has 2+ fillable fields → offer guided form filling instead of
        // just the flat failure. Any other failure pattern (different tools,
        // or fewer than 2 fillable fields) falls through to flatFailure unchanged.
        const bothFillAttempts =
          (action.tool === 'search' || action.tool === 'input_text') &&
          (prevStep.tool === 'search' || prevStep.tool === 'input_text');
        if (bothFillAttempts) {
          const fillableFields = getFillableFields(pageData.elements);
          if (fillableFields.length >= 2) {
            return { ...flatFailure, suggestGuidedForm: { fields: fillableFields } };
          }
        }

        return flatFailure;
      }
    }

    // ── 6. Settle: let the DOM re-render before next observation ──────────────
    await waitMs(SETTLE_DELAY_MS);
    step++;
  }

  callbacks.onStatus?.('done');
  return {
    success: false,
    message: `I couldn't finish "${task}" within ${MAX_LOOP_STEPS} steps. Try breaking it into smaller requests.`,
    steps: step,
  };
}
