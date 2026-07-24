/**
 * Unit tests for the "where am I" orientation command (whereAmICommand.ts).
 *
 * Covers:
 *   1. "where am i" / "where am i now" are recognized; near-miss phrasing is not
 *   2. runWhereAmICommand composes title + nearest heading + last action + section count
 *   3. Honest degradation when there's no active tab or the content script is unreachable
 *   4. Section count singular/plural wording
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageType } from '../src/shared/messages';

// ── chrome stubs ──────────────────────────────────────────────────────────────

const mockTTS = { speak: vi.fn(), stop: vi.fn() };
const mockTabsQuery = vi.fn();
const mockTabsSendMessage = vi.fn();
const mockStorage = {
  get: vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
  set: vi.fn((_: unknown, cb?: () => void) => { cb?.(); }),
};

vi.stubGlobal('chrome', {
  tts: mockTTS,
  storage: { local: mockStorage },
  tabs: {
    query: mockTabsQuery,
    sendMessage: mockTabsSendMessage,
  },
  runtime: { lastError: null as { message: string } | null },
});

// Import AFTER stubbing chrome
import { isWhereAmICommand, runWhereAmICommand } from '../src/ui/sidepanel/whereAmICommand';
import { useStore } from '../src/ui/sidepanel/store';

const MOCK_TAB_ID = 9;

function buildRegions() {
  document.body.innerHTML = `
    <div id="announce-region" role="status" aria-live="polite" aria-atomic="true"></div>
    <div id="assertive-region" role="alert" aria-live="assertive" aria-atomic="true"></div>
  `;
}

beforeEach(() => {
  vi.clearAllMocks();
  (chrome.runtime as { lastError: { message: string } | null }).lastError = null;
  buildRegions();
  useStore.setState({ srMode: false, messages: [] });

  mockTabsQuery.mockImplementation((_query: unknown, cb: (tabs: unknown[]) => void) => {
    cb([{ id: MOCK_TAB_ID }]);
  });
});

// ── Exact-match recognition ───────────────────────────────────────────────────

describe('isWhereAmICommand', () => {
  it('matches "where am i"', () => {
    expect(isWhereAmICommand('where am i')).toBe(true);
  });

  it('matches "where am i now"', () => {
    expect(isWhereAmICommand('where am i now')).toBe(true);
  });

  it('is case-insensitive and tolerates trailing punctuation', () => {
    expect(isWhereAmICommand('Where Am I?')).toBe(true);
    expect(isWhereAmICommand('  WHERE AM I NOW.  ')).toBe(true);
  });

  it('does NOT match a longer sentence containing the phrase', () => {
    expect(isWhereAmICommand('where am i on this form')).toBe(false);
  });

  it('does NOT match unrelated utterances', () => {
    expect(isWhereAmICommand('go back')).toBe(false);
    expect(isWhereAmICommand('what page is this')).toBe(false);
  });
});

// ── runWhereAmICommand: success path ──────────────────────────────────────────

describe('runWhereAmICommand — success', () => {
  it('composes title, nearest heading, last action, and section count', async () => {
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, msg: Record<string, unknown>, cb: (r: unknown) => void) => {
        expect(msg.type).toBe(MessageType.WHERE_AM_I);
        cb({
          url: 'https://example.com/article',
          title: 'Example Article',
          nearestHeading: 'History',
          sectionCount: 4,
        });
      },
    );
    useStore.setState({
      messages: [
        { id: '1', role: 'user', text: 'go to history' },
        { id: '2', role: 'assistant', text: 'Navigated to the History section.' },
      ],
    });

    await runWhereAmICommand();
    await new Promise((r) => setTimeout(r, 80));

    // tts.speak() segments multi-sentence text and speaks the first segment
    // first, auto-chaining to the rest (see tts.ts) — the announce-region
    // (writePolite, called unconditionally before tts.speak) carries the full,
    // unsegmented message, so assert against that instead.
    expect(document.getElementById('announce-region')?.textContent).toBe(
      'You\'re on Example Article. Near "History". Last action: Navigated to the History section. 4 sections on this page.',
    );
    expect(mockTTS.speak).toHaveBeenCalled();
  });

  it('uses singular wording for exactly 1 section', async () => {
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, _msg: Record<string, unknown>, cb: (r: unknown) => void) => {
        cb({ url: 'https://example.com/', title: 'Home', nearestHeading: null, sectionCount: 1 });
      },
    );

    await runWhereAmICommand();
    await new Promise((r) => setTimeout(r, 80));

    expect(document.getElementById('announce-region')?.textContent).toBe(
      "You're on Home. 1 section on this page.",
    );
  });

  it('omits the nearest-heading clause when there is none', async () => {
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, _msg: Record<string, unknown>, cb: (r: unknown) => void) => {
        cb({ url: 'https://example.com/', title: 'Home', nearestHeading: null, sectionCount: 0 });
      },
    );

    await runWhereAmICommand();
    await new Promise((r) => setTimeout(r, 80));

    expect(document.getElementById('announce-region')?.textContent).toBe(
      "You're on Home. 0 sections on this page.",
    );
  });

  it('does not speak when srMode is on, but still writes to the polite live region', async () => {
    useStore.setState({ srMode: true });
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, _msg: Record<string, unknown>, cb: (r: unknown) => void) => {
        cb({ url: 'https://example.com/', title: 'Home', nearestHeading: null, sectionCount: 2 });
      },
    );

    await runWhereAmICommand();
    await new Promise((r) => setTimeout(r, 80));

    expect(mockTTS.speak).not.toHaveBeenCalled();
    expect(document.getElementById('announce-region')?.textContent).toBe(
      "You're on Home. 2 sections on this page.",
    );
  });
});

// ── runWhereAmICommand: honest degradation ────────────────────────────────────

describe('runWhereAmICommand — no active tab or unreachable content script', () => {
  it('announces honestly when there is no active tab', async () => {
    mockTabsQuery.mockImplementation((_query: unknown, cb: (tabs: unknown[]) => void) => cb([]));

    await runWhereAmICommand();

    expect(mockTTS.speak).toHaveBeenCalledWith("I can't tell — no active page found.", expect.anything());
    expect(mockTabsSendMessage).not.toHaveBeenCalled();
  });

  it('announces honestly when the content script is unreachable', async () => {
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, _msg: Record<string, unknown>, cb: (r: unknown) => void) => {
        (chrome.runtime as { lastError: { message: string } | null }).lastError = {
          message: 'Could not establish connection. Receiving end does not exist.',
        };
        cb(undefined);
        (chrome.runtime as { lastError: { message: string } | null }).lastError = null;
      },
    );

    await runWhereAmICommand();
    await new Promise((r) => setTimeout(r, 80));

    expect(document.getElementById('announce-region')?.textContent).toBe(
      "I can't tell — the page isn't reachable right now. Try reloading it.",
    );
  });
});
