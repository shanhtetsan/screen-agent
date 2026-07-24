/**
 * Unit tests for the "read the source" answer-grounding follow-up
 * (readSourceCommand.ts).
 *
 * Covers:
 *   1. "read the source" is recognized as the command (exact-match, tolerant
 *      of case/punctuation)
 *   2. similar-but-inexact phrasing is NOT recognized
 *   3. speaks the most recent assistant message's grounded source text when present
 *   4. gives an honest fallback when the most recent assistant message has no source
 *   5. gives the honest fallback when there is no assistant message at all
 *   6. srMode routes to aria-live instead of chrome.tts, same as goBackCommand.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── chrome stubs ──────────────────────────────────────────────────────────────

const mockTTS = { speak: vi.fn(), stop: vi.fn() };

vi.stubGlobal('chrome', {
  tts: mockTTS,
  storage: {
    local: {
      get: vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
      set: vi.fn((_: unknown, cb?: () => void) => { cb?.(); }),
    },
  },
});

// Import AFTER stubbing chrome
import { isReadSourceCommand, runReadSourceCommand } from '../src/ui/sidepanel/readSourceCommand';
import { useStore } from '../src/ui/sidepanel/store';

function buildRegions() {
  document.body.innerHTML = `
    <div id="announce-region" role="status" aria-live="polite" aria-atomic="true"></div>
    <div id="assertive-region" role="alert" aria-live="assertive" aria-atomic="true"></div>
  `;
}

beforeEach(() => {
  vi.clearAllMocks();
  buildRegions();
  useStore.setState({ srMode: false, messages: [] });
});

// ── Exact-match recognition ───────────────────────────────────────────────────

describe('isReadSourceCommand', () => {
  it('matches "read the source"', () => {
    expect(isReadSourceCommand('read the source')).toBe(true);
  });

  it('is case-insensitive and tolerates trailing punctuation', () => {
    expect(isReadSourceCommand('Read The Source!')).toBe(true);
    expect(isReadSourceCommand('  READ THE SOURCE.  ')).toBe(true);
  });

  it('does NOT match inexact phrasing (exact-match only)', () => {
    expect(isReadSourceCommand('read me the source')).toBe(false);
    expect(isReadSourceCommand('can you read the source')).toBe(false);
    expect(isReadSourceCommand('read the source please')).toBe(false);
  });

  it('does NOT match unrelated utterances', () => {
    expect(isReadSourceCommand('what is the deadline')).toBe(false);
    expect(isReadSourceCommand('read')).toBe(false);
  });
});

// ── runReadSourceCommand — grounded answer present ───────────────────────────

describe('runReadSourceCommand — most recent assistant message has a source', () => {
  it('speaks the source segment text via tts.speak when not in srMode', () => {
    useStore.setState({
      messages: [
        { id: '1', role: 'user', text: 'tell me about the deadline' },
        {
          id: '2',
          role: 'assistant',
          text: 'The deadline is March 1st.\n\nFrom the "Deadline" section.',
          source: { headingText: 'Deadline', segmentText: 'The application deadline is March 1st.' },
        },
      ],
    });

    runReadSourceCommand();

    expect(mockTTS.speak).toHaveBeenCalledWith(
      'The application deadline is March 1st.',
      expect.anything(),
    );
  });

  it('does not speak when srMode is on, but writes the source text to the polite live region', async () => {
    useStore.setState({
      srMode: true,
      messages: [
        {
          id: '1',
          role: 'assistant',
          text: 'The deadline is March 1st.\n\nFrom the "Deadline" section.',
          source: { headingText: 'Deadline', segmentText: 'The application deadline is March 1st.' },
        },
      ],
    });

    runReadSourceCommand();
    await new Promise((r) => setTimeout(r, 80));

    expect(mockTTS.speak).not.toHaveBeenCalled();
    expect(document.getElementById('announce-region')?.textContent).toBe(
      'The application deadline is March 1st.',
    );
  });

  it('uses the MOST RECENT assistant message, ignoring an earlier grounded one', () => {
    useStore.setState({
      messages: [
        {
          id: '1',
          role: 'assistant',
          text: 'Old answer.',
          source: { headingText: 'Old', segmentText: 'Old source text.' },
        },
        { id: '2', role: 'user', text: 'a different question' },
        { id: '3', role: 'assistant', text: 'New answer, not grounded.' },
      ],
    });

    runReadSourceCommand();

    expect(mockTTS.speak).toHaveBeenCalledWith(
      "I don't have a specific source for that.",
      expect.anything(),
    );
  });
});

// ── runReadSourceCommand — honest fallback ───────────────────────────────────

describe('runReadSourceCommand — no grounded source available', () => {
  it('gives an honest fallback when the most recent assistant message has no source', () => {
    useStore.setState({
      messages: [
        { id: '1', role: 'user', text: 'summarize this page' },
        { id: '2', role: 'assistant', text: 'This page is about widgets.' },
      ],
    });

    runReadSourceCommand();

    expect(mockTTS.speak).toHaveBeenCalledWith(
      "I don't have a specific source for that.",
      expect.anything(),
    );
  });

  it('gives an honest fallback when there is no assistant message at all', () => {
    useStore.setState({ messages: [] });

    runReadSourceCommand();

    expect(mockTTS.speak).toHaveBeenCalledWith(
      "I don't have a specific source for that.",
      expect.anything(),
    );
  });
});
