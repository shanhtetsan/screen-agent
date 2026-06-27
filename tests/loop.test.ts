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

import { runLoop } from '../src/agent/loop';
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

    const result = await runLoop('open settings', {
      onStep: (step) => steps.push(step),
    });

    expect(result.success).toBe(true);
    // onStep should have been called for both clicks
    expect(steps).toEqual([0, 1]);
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

    const result = await runLoop('go to the history section');
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/History/);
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

    const result = await runLoop('what is this page about');
    expect(result.success).toBe(true);
    expect(result.message).toContain('widgets');
    // Only one EXTRACT_PAGE call — QA doesn't re-observe
    const extractCalls = mockTabsSendMessage.mock.calls.filter(
      ([, msg]) => msg.type === MessageType.EXTRACT_PAGE
    );
    expect(extractCalls).toHaveLength(1);
  });
});
