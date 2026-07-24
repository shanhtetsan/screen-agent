/**
 * Unit tests for the ReAct loop's termination logic.
 *
 * Tests verify:
 *   1. Multi-step click: loop continues after a successful click_element (no early exit)
 *   2. URL-change sentinel: loop terminates with success when the URL changes
 *   3. done emission: loop terminates when the model emits done
 *   4. Identical-repeat guard: loop terminates when the model repeats a failed action
 *   5. Search terminator: loop terminates immediately after a successful search
 *   6. navigate_to_section regression: still works for in-page heading jumps
 *   7. Q&A regression: answer_question still terminates immediately
 *
 * Chrome APIs are fully mocked. chatComplete is mocked to return controlled JSON.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MessageType } from '../src/shared/messages';

// ── Chrome API mock ───────────────────────────────────────────────────────────

const mockTabsSendMessage = vi.fn();
const mockTabsQuery = vi.fn();

vi.stubGlobal('chrome', {
  tabs: {
    query: mockTabsQuery,
    sendMessage: mockTabsSendMessage,
  },
  runtime: { lastError: null },
  scripting: { executeScript: vi.fn() },
});

// ── LLM mock ─────────────────────────────────────────────────────────────────

vi.mock('../src/agent/llm', () => ({
  chatComplete: vi.fn(),
}));

// ── Imports (after mocks) ─────────────────────────────────────────────────────

import { runLoop, requestLoopCancel, _resetLoopCancel } from '../src/agent/loop';
import { chatComplete } from '../src/agent/llm';

// ── Helpers ───────────────────────────────────────────────────────────────────

const MOCK_TAB_ID = 42;

function pageData(url: string, title: string, elements: unknown[] = []) {
  return { url, title, elements, headings: [], segments: [] };
}

// Sets up mockTabsQuery to return a tab, and mockTabsSendMessage as a call-sequence.
// Each entry in `sequence` handles one sendMessage call in order.
// If there are more calls than entries, the last entry is repeated.
function setupMocks(sequence: Array<(msg: Record<string, unknown>) => unknown>) {
  mockTabsQuery.mockImplementation((_query: unknown, cb: (tabs: unknown[]) => void) => {
    cb([{ id: MOCK_TAB_ID }]);
  });

  let callIndex = 0;
  mockTabsSendMessage.mockImplementation(
    (_tabId: number, message: Record<string, unknown>, callback: (r: unknown) => void) => {
      const handler = sequence[Math.min(callIndex, sequence.length - 1)];
      callIndex++;
      callback(handler(message));
    },
  );
}

// Shorthand for a PING→OK response
const PING_OK = (msg: Record<string, unknown>) =>
  msg.type === MessageType.PING ? { ok: true } : null;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(chatComplete).mockReset();
  _resetLoopCancel();
});

// ── 1. Multi-step click — loop continues after successful click ───────────────

describe('multi-step click — loop does NOT terminate on first successful click', () => {
  it('executes two consecutive clicks before terminating on URL change', async () => {
    const URL_A = 'https://app.example.com/home';
    const URL_B = 'https://app.example.com/grades';

    // LLM response sequence:
    //   step 0: click "Assessment" (index 1)
    //   step 1: click "Grades" (index 2)
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}')
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":2}}');

    // Message sequence:
    // 1. PING → ok
    // 2. EXTRACT_PAGE (step 0) → URL_A, "Assessment" visible
    // 3. EXECUTE_ACTION click index 1 → success "Clicked Assessment"
    // 4. EXTRACT_PAGE (step 1) → URL_A (same), "Grades" now visible (dropdown opened)
    // 5. EXECUTE_ACTION click index 2 → success "Clicked Grades"
    // 6. EXTRACT_PAGE (step 2) → URL_B (changed) → URL sentinel fires
    setupMocks([
      () => ({ ok: true }),                                    // PING
      () => pageData(URL_A, 'Home', [
        { index: 1, tag: 'button', text: 'Assessment', role: null, type: null },
      ]),                                                      // EXTRACT step 0
      () => ({ success: true, message: 'Clicked Assessment' }),// EXECUTE step 0
      () => pageData(URL_A, 'Home', [
        { index: 1, tag: 'button', text: 'Assessment', role: null, type: null },
        { index: 2, tag: 'a', text: 'Grades', role: null, type: null },
      ]),                                                      // EXTRACT step 1
      () => ({ success: true, message: 'Clicked Grades' }),   // EXECUTE step 1
      () => pageData(URL_B, 'Grades', []),                    // EXTRACT step 2 → URL changed
    ]);

    const result = await runLoop('go to grades');

    expect(result.success).toBe(true);
    // chatComplete should have been called twice — once per click step
    expect(vi.mocked(chatComplete)).toHaveBeenCalledTimes(2);
    // Message should mention the new page title or navigation
    expect(result.message).toMatch(/grades/i);
    expect(result.steps).toBe(2);
  });

  it('records both clicks in history before stopping', async () => {
    const URL_A = 'https://app.example.com/home';
    const URL_B = 'https://app.example.com/settings';
    const steps: number[] = [];

    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}')
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":2}}');

    setupMocks([
      () => ({ ok: true }),
      () => pageData(URL_A, 'Home', [{ index: 1, tag: 'a', text: 'Menu', role: null, type: null }]),
      () => ({ success: true, message: 'Clicked Menu' }),
      () => pageData(URL_A, 'Home', [
        { index: 1, tag: 'a', text: 'Menu', role: null, type: null },
        { index: 2, tag: 'a', text: 'Settings', role: null, type: null },
      ]),
      () => ({ success: true, message: 'Clicked Settings' }),
      () => pageData(URL_B, 'Settings', []),
    ]);

    const traceSteps: Array<{ label: string; status: string; speakAloud?: boolean }> = [];
    const result = await runLoop('open settings', {
      onStep: (step) => steps.push(step),
      onTraceStep: (step) => traceSteps.push(step),
    });

    expect(result.success).toBe(true);
    // onStep should have been called for both clicks
    expect(steps).toEqual([0, 1]);
    // Ordinary in-progress trace steps (clicks) have no following spoken
    // result of their own — speakAloud must stay unset (default true) so
    // useLoop.ts still speaks them, unlike the answer_question/
    // navigate_to_section terminal cases.
    expect(traceSteps.every((s) => s.speakAloud === undefined)).toBe(true);
  });
});

// ── 2. URL-change sentinel ────────────────────────────────────────────────────

describe('URL-change sentinel terminates with success', () => {
  it('terminates when URL changes between two EXTRACT_PAGE calls', async () => {
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}');

    setupMocks([
      () => ({ ok: true }),                                           // PING
      () => pageData('https://site.com/a', 'Page A', [
        { index: 1, tag: 'a', text: 'Go', role: null, type: null },
      ]),                                                             // EXTRACT step 0
      () => ({ success: true, message: 'Clicked Go' }),              // EXECUTE step 0
      () => pageData('https://site.com/b', 'Page B', []),            // EXTRACT step 1 → URL changed
    ]);

    const result = await runLoop('click go');
    expect(result.success).toBe(true);
    // Uses the new page's title in the message
    expect(result.message).toMatch(/Page B/i);
  });

  it('does NOT terminate when URL stays the same across steps', async () => {
    const SAME_URL = 'https://site.com/home';

    // Two steps: click button → dropdown opens (same URL) → model emits done
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}')
      .mockResolvedValueOnce('{"tool":"done","params":{"message":"Dropdown opened.","success":true}}');

    setupMocks([
      () => ({ ok: true }),
      () => pageData(SAME_URL, 'Home', [
        { index: 1, tag: 'button', text: 'Open Menu', role: null, type: null },
      ]),
      () => ({ success: true, message: 'Clicked Open Menu' }),
      () => pageData(SAME_URL, 'Home', [
        { index: 1, tag: 'button', text: 'Open Menu', role: null, type: null },
        { index: 2, tag: 'a', text: 'Sub-item', role: null, type: null },
      ]),
      // The model sees the new elements and emits done
    ]);

    const result = await runLoop('open the menu');
    expect(result.success).toBe(true);
    expect(result.message).toBe('Dropdown opened.');
  });
});

// ── 3. done emission ──────────────────────────────────────────────────────────

describe('done emission from the model terminates the loop', () => {
  it('terminates immediately when model emits done on first step', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"done","params":{"message":"Task complete.","success":true}}'
    );

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'Home', []),
    ]);

    const result = await runLoop('do nothing');
    expect(result.success).toBe(true);
    expect(result.message).toBe('Task complete.');
    expect(result.steps).toBe(0);
  });

  it('terminates with failure when model emits done success=false', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"done","params":{"message":"Cannot find element.","success":false}}'
    );

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'Home', []),
    ]);

    const result = await runLoop('click missing button');
    expect(result.success).toBe(false);
    expect(result.message).toBe('Cannot find element.');
  });
});

// ── 4. Identical-repeat guard ─────────────────────────────────────────────────

describe('identical-repeat guard stops the loop', () => {
  it('terminates when model repeats the same failed click_element', async () => {
    // Both steps: same click on index 1, both fail
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}')
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}');

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'Home', [
        { index: 1, tag: 'button', text: 'Submit', role: null, type: null },
      ]),
      () => ({ success: false, message: 'Element is not clickable' }),
      () => pageData('https://site.com/', 'Home', [
        { index: 1, tag: 'button', text: 'Submit', role: null, type: null },
      ]),
      // Guard fires on step 1 before EXECUTE — no 5th call needed
    ]);

    const result = await runLoop('click submit');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/kept choosing/i);
  });
});

// ── 5. Search terminator ──────────────────────────────────────────────────────

describe('search terminates immediately after success', () => {
  it('returns after a successful search without re-observing', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"search","params":{"index":0,"query":"test query"}}'
    );

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'Home', [
        { index: 0, tag: 'input', text: 'Search', role: null, type: 'search' },
      ]),
      () => ({ success: true, message: 'Searched for "test query"' }),
    ]);

    const result = await runLoop('search for test query');
    expect(result.success).toBe(true);
    expect(result.message).toContain('test query');
    // Only one chatComplete call — search terminates, no second LLM call
    expect(vi.mocked(chatComplete)).toHaveBeenCalledTimes(1);
  });
});

// ── 6. navigate_to_section regression ────────────────────────────────────────

describe('navigate_to_section still works for in-page heading jumps', () => {
  it('scrolls to a matching heading and returns its name', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"navigate_to_section","params":{"target":"history"}}'
    );

    setupMocks([
      () => ({ ok: true }),
      () => ({
        url: 'https://en.wikipedia.org/wiki/Example',
        title: 'Example',
        elements: [],
        headings: [{ level: 2, text: 'History', xpath: '//h2[1]' }],
        segments: [],
      }),
      (msg: Record<string, unknown>) => {
        // SCROLL_TO_ELEMENT message
        if (msg.type === MessageType.SCROLL_TO_ELEMENT) {
          return { success: true, message: 'Scrolled to heading' };
        }
        return { success: false, message: 'Unexpected message' };
      },
    ]);

    const traceSteps: Array<{ label: string; status: string; speakAloud?: boolean }> = [];
    const result = await runLoop('go to the history section', {
      onTraceStep: (step) => traceSteps.push(step),
    });
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/History/);
    // speakAloud: false — result.message is spoken by useLoop.ts right after this
    // trace step; speaking the label too would get cut off by that call (the
    // "Found answer" double-speak race, same fix as answer_question below).
    expect(traceSteps).toEqual([
      expect.objectContaining({ speakAloud: false }),
    ]);
  });

  it('returns honest not-found when heading does not exist', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"navigate_to_section","params":{"target":"economy"}}'
    );

    setupMocks([
      () => ({ ok: true }),
      () => ({
        url: 'https://en.wikipedia.org/wiki/Example',
        title: 'Example',
        elements: [],
        headings: [{ level: 2, text: 'History', xpath: '//h2[1]' }],
        segments: [],
      }),
    ]);

    const result = await runLoop('go to economy section');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/couldn't find/i);
    expect(result.message).toMatch(/economy/i);
  });
});

// ── 7. Q&A regression ────────────────────────────────────────────────────────

describe('answer_question terminates immediately', () => {
  it('answers from page data without executing DOM actions', async () => {
    vi.mocked(chatComplete)
      // Loop step: LLM picks answer_question
      .mockResolvedValueOnce('{"tool":"answer_question","params":{"question":"what is this page about"}}')
      // QA answerQuestion → chatComplete is called internally
      .mockResolvedValueOnce('This page is about widgets.');

    setupMocks([
      () => ({ ok: true }),
      () => ({
        url: 'https://site.com/',
        title: 'Widgets',
        elements: [],
        headings: [{ level: 1, text: 'Widget overview', xpath: '//h1[1]' }],
        segments: [{ tag: 'p', text: 'Widgets are useful tools.', xpath: '//p[1]', parentHeading: null }],
      }),
    ]);

    const traceSteps: Array<{ label: string; status: string; speakAloud?: boolean }> = [];
    const result = await runLoop('what is this page about', {
      onTraceStep: (step) => traceSteps.push(step),
    });
    expect(result.success).toBe(true);
    expect(result.message).toContain('widgets');
    // speakAloud: false — the answer itself is spoken by useLoop.ts right after
    // this trace step fires; without this, "Found answer" gets stop()'d
    // mid-word by that very next tts.speak() call (confirmed live).
    expect(traceSteps).toEqual([
      { label: 'Found answer', status: 'done', speakAloud: false },
    ]);
    // Only one EXTRACT_PAGE call — QA doesn't re-observe
    const extractCalls = mockTabsSendMessage.mock.calls.filter(
      ([, msg]) => msg.type === MessageType.EXTRACT_PAGE
    );
    expect(extractCalls).toHaveLength(1);
  });
});

// ── 8. Label-based unproductive-repeat guard ──────────────────────────────────

describe('label-based unproductive-repeat guard stops the loop', () => {
  it('blocks same-label back-to-back successful clicks (Tools → Tools, different indices)', async () => {
    // Re-extraction renumbers "Tools" from index 5 to index 3 after a click,
    // but the label stays the same. The index-based guard would miss this;
    // the label-based guard must catch it.
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":5}}')
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":3}}');

    setupMocks([
      () => ({ ok: true }),                                              // PING
      () => pageData('https://site.com/', 'LMS', [
        { index: 5, tag: 'button', text: 'Tools', role: null, type: null },
      ]),                                                                // EXTRACT step 0
      () => ({ success: true, message: 'Clicked Tools' }),              // EXECUTE step 0
      () => pageData('https://site.com/', 'LMS', [
        { index: 3, tag: 'button', text: 'Tools', role: null, type: null },
      ]),                                                                // EXTRACT step 1
      // Label guard fires — no EXECUTE on step 1
    ]);

    const result = await runLoop('go to grades');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/kept choosing/i);
    expect(vi.mocked(chatComplete)).toHaveBeenCalledTimes(2);
  });

  it('does NOT block a legitimate two-step click (Assessment → Grades)', async () => {
    const URL_A = 'https://lms.example.com/home';
    const URL_B = 'https://lms.example.com/grades';

    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}')
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":2}}');

    setupMocks([
      () => ({ ok: true }),
      () => pageData(URL_A, 'Home', [
        { index: 1, tag: 'button', text: 'Assessment', role: null, type: null },
      ]),
      () => ({ success: true, message: 'Clicked Assessment' }),
      () => pageData(URL_A, 'Home', [
        { index: 1, tag: 'button', text: 'Assessment', role: null, type: null },
        { index: 2, tag: 'a', text: 'Grades', role: null, type: null },
      ]),
      () => ({ success: true, message: 'Clicked Grades' }),
      () => pageData(URL_B, 'Grades', []),
    ]);

    const result = await runLoop('go to grades');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/grades/i);
    expect(vi.mocked(chatComplete)).toHaveBeenCalledTimes(2);
  });

  it('does NOT block wizard Next→input_text→Next pattern (login form)', async () => {
    // Simulates a two-step login wizard: click Next (after email) → type password → click Next.
    // The A→B→A oscillation check was removed because it caused false failures here.
    // The loop should reach the URL change (login success) and return success.
    const URL_HOME = 'https://lms.example.com/home';

    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}')          // Next (after email)
      .mockResolvedValueOnce('{"tool":"input_text","params":{"index":2,"text":"pw"}}') // type password
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}');         // Next again (submit)

    setupMocks([
      () => ({ ok: true }),                                              // PING
      () => pageData('https://lms.example.com/login', 'Login', [
        { index: 1, tag: 'button', text: 'Next', role: null, type: null },
        { index: 2, tag: 'input', text: 'Email', role: null, type: 'email' },
      ]),                                                                // EXTRACT step 0
      () => ({ success: true, message: 'Clicked Next' }),               // EXECUTE step 0
      () => pageData('https://lms.example.com/login', 'Login', [
        { index: 1, tag: 'button', text: 'Next', role: null, type: null },
        { index: 2, tag: 'input', text: 'Password', role: null, type: 'password' },
      ]),                                                                // EXTRACT step 1
      () => ({ success: true, message: 'Typed text' }),                 // EXECUTE step 1 (input)
      () => pageData('https://lms.example.com/login', 'Login', [
        { index: 1, tag: 'button', text: 'Next', role: null, type: null },
      ]),                                                                // EXTRACT step 2
      () => ({ success: true, message: 'Clicked Next' }),               // EXECUTE step 2
      () => pageData(URL_HOME, 'LMS Home', []),                         // EXTRACT step 3 → URL changed
    ]);

    const result = await runLoop('log in');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/lms home/i);
    // All three LLM calls happened — the wizard was NOT blocked mid-flow
    expect(vi.mocked(chatComplete)).toHaveBeenCalledTimes(3);
  });
});

// ── 9. Guard fires after target already reached → success ────────────────────

describe('label guard recognizes reached target = success', () => {
  it('reports "Opened Grades" when guard fires after Grades was already successfully clicked', async () => {
    // Scenario: "go to grades"
    //   step 0: click Assessment (dropdown opens, same URL)
    //   step 1: Grades appears → click Grades (content script returns success,
    //           but SPA navigation takes >300ms so URL hasn't changed yet at step 2)
    //   step 2: EXTRACT still shows old URL; Grades nav-link on new page is visible
    //           → model picks Grades again → isUnproductiveRepeat fires (A→A)
    //           → last click was Grades (success), "grades" ∈ task → return success
    const URL_A = 'https://lms.example.com/home';

    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":1}}') // Assessment
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":2}}') // Grades
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":5}}'); // Grades (renumbered on new page)

    setupMocks([
      () => ({ ok: true }),                                                    // PING
      () => pageData(URL_A, 'Home', [
        { index: 1, tag: 'button', text: 'Assessment', role: null, type: null },
      ]),                                                                      // EXTRACT step 0
      () => ({ success: true, message: 'Clicked Assessment' }),               // EXECUTE step 0
      () => pageData(URL_A, 'Home', [
        { index: 1, tag: 'button', text: 'Assessment', role: null, type: null },
        { index: 2, tag: 'a', text: 'Grades', role: null, type: null },
      ]),                                                                      // EXTRACT step 1
      () => ({ success: true, message: 'Clicked Grades' }),                   // EXECUTE step 1
      () => pageData(URL_A, 'Grades', [                                        // EXTRACT step 2 — URL unchanged (SPA nav pending)
        { index: 5, tag: 'a', text: 'Grades', role: null, type: null },      // Grades nav-link on new page
      ]),                                                                      // guard fires before EXECUTE step 2
    ]);

    const result = await runLoop('go to grades');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/opened grades/i);
    // All three LLM calls happened; guard fired before the third EXECUTE
    expect(vi.mocked(chatComplete)).toHaveBeenCalledTimes(3);
  });

  it('still reports failure when guard fires but last click does NOT match the task', async () => {
    // Tools → Tools with task "go to grades": "tools" not in task → genuine spin → failure
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":5}}') // Tools
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":3}}'); // Tools again (renumbered)

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'LMS', [
        { index: 5, tag: 'button', text: 'Tools', role: null, type: null },
      ]),
      () => ({ success: true, message: 'Clicked Tools' }),
      () => pageData('https://site.com/', 'LMS', [
        { index: 3, tag: 'button', text: 'Tools', role: null, type: null },
      ]),
    ]);

    const result = await runLoop('go to grades');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/kept choosing/i);
  });

  it('still reports failure when guard fires and the matching click had failed', async () => {
    // Model tries Grades (fails) then tries Grades again with a different index.
    // isUnproductiveRepeat fires; last click was Grades but result.success=false → still failure.
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":2}}') // Grades — fails
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":5}}'); // Grades again (renumbered)

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'LMS', [
        { index: 2, tag: 'a', text: 'Grades', role: null, type: null },
      ]),
      () => ({ success: false, message: 'Element not clickable' }),           // click FAILS
      () => pageData('https://site.com/', 'LMS', [
        { index: 5, tag: 'a', text: 'Grades', role: null, type: null },
      ]),
    ]);

    const result = await runLoop('go to grades');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/kept choosing/i);
  });
});

// ── 10. Channel-closed on EXECUTE_ACTION = navigation success ─────────────────

describe('channel-closed error on EXECUTE click is treated as navigation success', () => {
  it('returns success with "Opened X" when click closes the message channel', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"click_element","params":{"index":1}}'
    );

    mockTabsQuery.mockImplementation((_: unknown, cb: (tabs: unknown[]) => void) => {
      cb([{ id: MOCK_TAB_ID }]);
    });

    let callIdx = 0;
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, msg: Record<string, unknown>, callback: (r: unknown) => void) => {
        callIdx++;
        if (callIdx === 1) {
          callback({ ok: true });                                        // PING
        } else if (callIdx === 2) {
          callback(pageData('https://site.com/', 'Home', [
            { index: 1, tag: 'a', text: 'Grades', role: null, type: null },
          ]));                                                           // EXTRACT step 0
        } else if (callIdx === 3 && msg.type === MessageType.EXECUTE_ACTION) {
          // Click navigated the page — Chrome closes the message channel
          const runtimeMock = chrome.runtime as { lastError: { message: string } | null };
          runtimeMock.lastError = { message: 'The message port closed before a response was received.' };
          callback(undefined);
          runtimeMock.lastError = null;
        }
      }
    );

    const result = await runLoop('open grades');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/grades/i);
    expect(result.message).toMatch(/opened/i);
  });
});

describe('channel-closed error on EXECUTE search is treated as navigation success', () => {
  it('returns success with "Searched for X" when search navigation closes the message channel', async () => {
    // Mirrors the click channel-close test above: search's requestSubmit()/
    // Enter-key path navigates a page (e.g. Amazon) just like a click does,
    // and Chrome can close the message channel before the content script's
    // response arrives. This must be treated as a genuine success, not the
    // "That didn't work" false negative reported live on Amazon.
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"search","params":{"index":0,"query":"france 2026 world cup jersey"}}'
    );

    mockTabsQuery.mockImplementation((_: unknown, cb: (tabs: unknown[]) => void) => {
      cb([{ id: MOCK_TAB_ID }]);
    });

    let callIdx = 0;
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, msg: Record<string, unknown>, callback: (r: unknown) => void) => {
        callIdx++;
        if (callIdx === 1) {
          callback({ ok: true });                                        // PING
        } else if (callIdx === 2) {
          callback(pageData('https://amazon.com/', 'Amazon', [
            { index: 0, tag: 'input', text: 'Search', role: null, type: 'search' },
          ]));                                                           // EXTRACT step 0
        } else if (callIdx === 3 && msg.type === MessageType.EXECUTE_ACTION) {
          // Search submitted and navigated the page — channel closes before
          // the content script can respond, same race as a navigating click.
          const runtimeMock = chrome.runtime as { lastError: { message: string } | null };
          runtimeMock.lastError = { message: 'The message port closed before a response was received.' };
          callback(undefined);
          runtimeMock.lastError = null;
        }
      }
    );

    const result = await runLoop('search for france 2026 world cup jersey');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/searched/i);
    expect(result.message).toMatch(/france 2026 world cup jersey/i);
  });
});

// ── 11. Channel-closed on EXTRACT_PAGE = navigation success ──────────────────

describe('channel-closed error on EXTRACT_PAGE is treated as navigation success', () => {
  it('returns "Opened X" when the next extraction fails because the page is loading', async () => {
    // Scenario: click Grades succeeds, but the page loads during the 300ms settle
    // so the NEXT EXTRACT_PAGE hits a dead content script.
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"click_element","params":{"index":1}}'
    );

    mockTabsQuery.mockImplementation((_: unknown, cb: (tabs: unknown[]) => void) => {
      cb([{ id: MOCK_TAB_ID }]);
    });

    let callIdx = 0;
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, _msg: Record<string, unknown>, callback: (r: unknown) => void) => {
        callIdx++;
        if (callIdx === 1) {
          callback({ ok: true });                                        // PING
        } else if (callIdx === 2) {
          callback(pageData('https://lms.com/home', 'Home', [
            { index: 1, tag: 'a', text: 'Grades', role: null, type: null },
          ]));                                                           // EXTRACT step 0
        } else if (callIdx === 3) {
          callback({ success: true, message: 'Clicked Grades' });       // EXECUTE step 0
        } else if (callIdx === 4) {
          // EXTRACT step 1 — page is navigating, channel closed
          const runtimeMock = chrome.runtime as { lastError: { message: string } | null };
          runtimeMock.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          callback(undefined);
          runtimeMock.lastError = null;
        }
      }
    );

    const result = await runLoop('go to grades');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/grades/i);
    expect(result.message).toMatch(/opened/i);
  });
});

// ── 12. Cancellation ("stop" command mid-task) ────────────────────────────────

describe('cancellation via requestLoopCancel', () => {
  it('exits immediately when cancellation was requested before the loop starts', async () => {
    requestLoopCancel();
    setupMocks([() => ({ ok: true })]); // PING only — no EXTRACT_PAGE/chatComplete should occur

    const result = await runLoop('do something');

    expect(result.cancelled).toBe(true);
    expect(result.success).toBe(false);
    expect(result.message).toBe('Stopped by user.');
    expect(result.steps).toBe(0);
    expect(vi.mocked(chatComplete)).not.toHaveBeenCalled();
  });

  it('cancelling between steps exits cleanly at the next checkpoint, without a second LLM call', async () => {
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"click_element","params":{"index":1}}',
    );

    setupMocks([
      () => ({ ok: true }), // PING
      () => pageData('https://site.com/', 'Home', [
        { index: 1, tag: 'a', text: 'Menu', role: null, type: null },
      ]), // EXTRACT step 0
      () => { requestLoopCancel(); return { success: true, message: 'Clicked Menu' }; }, // EXECUTE step 0
    ]);

    const result = await runLoop('open menu');

    expect(result.cancelled).toBe(true);
    expect(result.success).toBe(false);
    expect(result.message).toBe('Stopped by user.');
    expect(result.steps).toBe(1); // reached the top of the second iteration before exiting
    expect(vi.mocked(chatComplete)).toHaveBeenCalledTimes(1); // did not proceed to a second think step
  });

  it('resets the cancel flag after firing, so the next runLoop call is unaffected', async () => {
    requestLoopCancel();
    setupMocks([() => ({ ok: true })]);
    const cancelledResult = await runLoop('first task');
    expect(cancelledResult.cancelled).toBe(true);

    vi.mocked(chatComplete).mockReset();
    vi.mocked(chatComplete).mockResolvedValueOnce(
      '{"tool":"done","params":{"message":"Done.","success":true}}',
    );
    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'Home', []),
    ]);

    const normalResult = await runLoop('second task');
    expect(normalResult.cancelled).toBeUndefined();
    expect(normalResult.success).toBe(true);
    expect(normalResult.message).toBe('Done.');
  });
});

// ── 13. Guided-form suggestion on two consecutive fill failures (Part 2a) ────

describe('two consecutive fill failures suggest guided form filling', () => {
  it('populates suggestGuidedForm when 2+ fillable fields exist on the page', async () => {
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"input_text","params":{"index":1,"text":"a@b.com"}}')
      .mockResolvedValueOnce('{"tool":"search","params":{"index":2,"query":"x"}}');

    const elements = [
      { index: 1, tag: 'input', text: 'Email', role: null, type: 'text' },
      { index: 2, tag: 'input', text: 'Password', role: null, type: 'password' },
      { index: 3, tag: 'button', text: 'Sign up', role: null, type: null },
    ];

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/signup', 'Sign up', elements),
      () => ({ success: false, message: 'Field is disabled' }),
      () => pageData('https://site.com/signup', 'Sign up', elements),
      () => ({ success: false, message: 'Field is disabled' }),
    ]);

    const result = await runLoop('sign up for the newsletter');

    expect(result.success).toBe(false);
    expect(result.suggestGuidedForm).toBeDefined();
    expect(result.suggestGuidedForm?.fields).toEqual([
      { index: 1, label: 'Email', isPassword: false },
      { index: 2, label: 'Password', isPassword: true },
    ]);
    // The flat failure message is still populated (used as the fallback if the
    // user declines the guided-form offer).
    expect(result.message).toMatch(/couldn't complete/i);
  });

  it('regression: does NOT suggest guided form with fewer than 2 fillable fields', async () => {
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"input_text","params":{"index":1,"text":"a@b.com"}}')
      .mockResolvedValueOnce('{"tool":"search","params":{"index":1,"query":"x"}}');

    const elements = [
      { index: 1, tag: 'input', text: 'Email', role: null, type: 'text' },
      { index: 2, tag: 'button', text: 'Sign up', role: null, type: null },
    ];

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/signup', 'Sign up', elements),
      () => ({ success: false, message: 'Field is disabled' }),
      () => pageData('https://site.com/signup', 'Sign up', elements),
      () => ({ success: false, message: 'Field is disabled' }),
    ]);

    const result = await runLoop('sign up for the newsletter');

    expect(result.success).toBe(false);
    expect(result.suggestGuidedForm).toBeUndefined();
    expect(result.message).toMatch(/couldn't complete/i);
  });

  it('regression: does NOT suggest guided form for two consecutive click_element failures, even with 2+ fillable fields present', async () => {
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":5}}')
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":6}}');

    const elements = [
      { index: 1, tag: 'input', text: 'Email', role: null, type: 'text' },
      { index: 2, tag: 'input', text: 'Password', role: null, type: 'password' },
      { index: 5, tag: 'button', text: 'Help', role: null, type: null },
      { index: 6, tag: 'button', text: 'Settings', role: null, type: null },
    ];

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'Page', elements),
      () => ({ success: false, message: 'Element is disabled' }),
      () => pageData('https://site.com/', 'Page', elements),
      () => ({ success: false, message: 'Element is disabled' }),
    ]);

    const result = await runLoop('click something');

    expect(result.success).toBe(false);
    expect(result.suggestGuidedForm).toBeUndefined();
    expect(result.message).toMatch(/couldn't complete/i);
  });

  it('regression: does NOT suggest guided form when only one of the two failures was a fill attempt', async () => {
    vi.mocked(chatComplete)
      .mockResolvedValueOnce('{"tool":"input_text","params":{"index":1,"text":"a@b.com"}}')
      .mockResolvedValueOnce('{"tool":"click_element","params":{"index":5}}');

    const elements = [
      { index: 1, tag: 'input', text: 'Email', role: null, type: 'text' },
      { index: 2, tag: 'input', text: 'Password', role: null, type: 'password' },
      { index: 5, tag: 'button', text: 'Help', role: null, type: null },
    ];

    setupMocks([
      () => ({ ok: true }),
      () => pageData('https://site.com/', 'Page', elements),
      () => ({ success: false, message: 'Field is disabled' }),
      () => pageData('https://site.com/', 'Page', elements),
      () => ({ success: false, message: 'Element is disabled' }),
    ]);

    const result = await runLoop('fill and click');

    expect(result.success).toBe(false);
    expect(result.suggestGuidedForm).toBeUndefined();
  });
});
