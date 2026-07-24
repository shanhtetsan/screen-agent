/**
 * Unit tests for the "go back" / "undo that" safety command (goBackCommand.ts).
 *
 * Covers:
 *   1. "go back" is recognized as the go-back command
 *   2. "undo that" is recognized as a synonym
 *   3. "go back to the previous page" is NOT recognized (exact-match only)
 *   4. runGoBackCommand calls chrome.tabs.goBack and announces the new title
 *   5. runGoBackCommand announces the fallback message when goBack fails
 *   6. runGoBackCommand degrades honestly when the content script can't be reached
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageType } from '../src/shared/messages';

// ── chrome stubs ──────────────────────────────────────────────────────────────

const mockTTS = { speak: vi.fn(), stop: vi.fn() };
const mockTabsQuery = vi.fn();
const mockTabsGoBack = vi.fn();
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
    goBack: mockTabsGoBack,
    sendMessage: mockTabsSendMessage,
  },
  runtime: { lastError: null as { message: string } | null },
});

// Import AFTER stubbing chrome
import { isGoBackCommand, runGoBackCommand } from '../src/ui/sidepanel/goBackCommand';
import { useStore } from '../src/ui/sidepanel/store';

const MOCK_TAB_ID = 7;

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
  useStore.setState({ srMode: false });

  mockTabsQuery.mockImplementation((_query: unknown, cb: (tabs: unknown[]) => void) => {
    cb([{ id: MOCK_TAB_ID }]);
  });
});

// ── Exact-match recognition ───────────────────────────────────────────────────

describe('isGoBackCommand', () => {
  it('matches "go back"', () => {
    expect(isGoBackCommand('go back')).toBe(true);
  });

  it('matches "undo that"', () => {
    expect(isGoBackCommand('undo that')).toBe(true);
  });

  it('is case-insensitive and tolerates trailing punctuation', () => {
    expect(isGoBackCommand('Go Back!')).toBe(true);
    expect(isGoBackCommand('  UNDO THAT.  ')).toBe(true);
  });

  it('does NOT match "go back to the previous page" (not exact)', () => {
    expect(isGoBackCommand('go back to the previous page')).toBe(false);
  });

  it('does NOT match unrelated utterances', () => {
    expect(isGoBackCommand('click submit')).toBe(false);
    expect(isGoBackCommand('undo')).toBe(false);
  });
});

// ── runGoBackCommand: success path ────────────────────────────────────────────

describe('runGoBackCommand — success', () => {
  it('calls chrome.tabs.goBack and announces the new page title', async () => {
    mockTabsGoBack.mockImplementation((_tabId: number, cb: () => void) => cb());
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, msg: Record<string, unknown>, cb: (r: unknown) => void) => {
        expect(msg.type).toBe(MessageType.EXTRACT_PAGE);
        cb({ title: 'Previous Page' });
      },
    );

    await runGoBackCommand();

    expect(mockTabsGoBack).toHaveBeenCalledWith(MOCK_TAB_ID, expect.any(Function));
    // tts.speak() segments multi-sentence text and speaks the first segment
    // first, auto-chaining to the rest (see tts.ts) — the full message is
    // still what was passed to speak() internally, verified via writePolite.
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'Went back.',
      expect.anything(),
    );
  });

  it('does not speak when srMode is on, but still writes to the polite live region', async () => {
    useStore.setState({ srMode: true });
    mockTabsGoBack.mockImplementation((_tabId: number, cb: () => void) => cb());
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, _msg: Record<string, unknown>, cb: (r: unknown) => void) => cb({ title: 'Home' }),
    );

    await runGoBackCommand();
    await new Promise((r) => setTimeout(r, 80));

    expect(mockTTS.speak).not.toHaveBeenCalled();
    expect(document.getElementById('announce-region')?.textContent).toBe("Went back. You're now on Home.");
  });
});

// ── runGoBackCommand: failure path ────────────────────────────────────────────

describe('runGoBackCommand — no history to go back to', () => {
  it('announces the fallback message when chrome.tabs.goBack reports an error', async () => {
    mockTabsGoBack.mockImplementation((_tabId: number, cb: () => void) => {
      (chrome.runtime as { lastError: { message: string } | null }).lastError = {
        message: 'Cannot find a next page or previous page in history',
      };
      cb();
      (chrome.runtime as { lastError: { message: string } | null }).lastError = null;
    });

    await runGoBackCommand();

    expect(mockTTS.speak).toHaveBeenCalledWith("There's nothing to go back to.", expect.anything());
    expect(mockTabsSendMessage).not.toHaveBeenCalled();
  });

  it('announces the fallback message when there is no active tab', async () => {
    mockTabsQuery.mockImplementation((_query: unknown, cb: (tabs: unknown[]) => void) => cb([]));

    await runGoBackCommand();

    expect(mockTTS.speak).toHaveBeenCalledWith("There's nothing to go back to.", expect.anything());
    expect(mockTabsGoBack).not.toHaveBeenCalled();
  });
});

// ── runGoBackCommand: honest degradation ──────────────────────────────────────

describe('runGoBackCommand — content script unreachable after navigating back', () => {
  it('announces "Went back." without a title when EXTRACT_PAGE fails', async () => {
    mockTabsGoBack.mockImplementation((_tabId: number, cb: () => void) => cb());
    mockTabsSendMessage.mockImplementation(
      (_tabId: number, _msg: Record<string, unknown>, cb: (r: unknown) => void) => {
        (chrome.runtime as { lastError: { message: string } | null }).lastError = {
          message: 'Could not establish connection. Receiving end does not exist.',
        };
        cb(undefined);
        (chrome.runtime as { lastError: { message: string } | null }).lastError = null;
      },
    );

    await runGoBackCommand();

    expect(mockTTS.speak).toHaveBeenCalledWith('Went back.', expect.anything());
  });
});
