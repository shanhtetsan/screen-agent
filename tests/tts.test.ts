/**
 * Unit tests for the TTS module (Feature #1).
 *
 * chrome.tts is not available in jsdom — we mock it here.
 * Tests verify state transitions and that the correct chrome.tts calls are made.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ── chrome.tts mock ───────────────────────────────────────────────────────────

const mockTTS = {
  speak: vi.fn(),
  stop: vi.fn(),
};

const mockStorage = {
  get: vi.fn((_keys: unknown, cb: (result: Record<string, unknown>) => void) => cb({})),
  set: vi.fn((_data: unknown, cb?: () => void) => { cb?.(); }),
};

vi.stubGlobal('chrome', {
  tts: mockTTS,
  storage: { local: mockStorage },
  runtime: { lastError: null },
});

// Import AFTER stubbing chrome
import {
  speak,
  announce,
  stop,
  pause,
  resume,
  setRate,
  setEnabled,
  isSpeaking,
  isPaused,
  isEnabled,
  getRate,
  loadPrefs,
  saveRate,
  _resetState,
} from '../src/ui/sidepanel/tts';

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  _resetState();
});

// ── speak ─────────────────────────────────────────────────────────────────────

describe('speak', () => {
  it('calls chrome.tts.stop then chrome.tts.speak', () => {
    speak('hello');
    expect(mockTTS.stop).toHaveBeenCalledOnce();
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'hello',
      expect.objectContaining({ enqueue: false }),
    );
  });

  it('sets _speaking to true', () => {
    speak('hello');
    expect(isSpeaking()).toBe(true);
  });

  it('does nothing when TTS is disabled', () => {
    setEnabled(false);
    speak('hello');
    expect(mockTTS.speak).not.toHaveBeenCalled();
  });

  it('speaks immediately when called while paused, discarding the paused text', () => {
    speak('first');
    pause();
    vi.clearAllMocks();
    speak('second');
    // Pause is scoped to what was playing — a new speak() abandons it and
    // speaks the new text right away, it does not queue.
    expect(mockTTS.stop).toHaveBeenCalledOnce();
    expect(mockTTS.speak).toHaveBeenCalledWith('second', expect.anything());
    expect(isPaused()).toBe(false);
    expect(isSpeaking()).toBe(true);
  });
});

// ── announce ──────────────────────────────────────────────────────────────────

describe('announce', () => {
  it('calls chrome.tts.stop then chrome.tts.speak regardless of enabled flag', () => {
    setEnabled(false); // announce bypasses the enabled guard
    announce('mode changed');
    expect(mockTTS.stop).toHaveBeenCalled();
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'mode changed',
      expect.objectContaining({ enqueue: false }),
    );
  });
});

// ── stop ──────────────────────────────────────────────────────────────────────

describe('stop', () => {
  it('calls chrome.tts.stop and resets state', () => {
    speak('hello');
    stop();
    expect(mockTTS.stop).toHaveBeenCalledTimes(2); // once in speak(), once in stop()
    expect(isSpeaking()).toBe(false);
    expect(isPaused()).toBe(false);
  });
});

// ── pause / resume ────────────────────────────────────────────────────────────

describe('pause', () => {
  it('sets paused state and calls chrome.tts.stop', () => {
    speak('hello');
    pause();
    expect(isPaused()).toBe(true);
    expect(isSpeaking()).toBe(false);
  });

  it('does nothing if already paused', () => {
    speak('hello');
    pause();
    vi.clearAllMocks();
    pause(); // second pause — no-op
    expect(mockTTS.stop).not.toHaveBeenCalled();
  });

  it('does nothing if not speaking', () => {
    pause(); // never started
    expect(isPaused()).toBe(false);
  });
});

describe('resume', () => {
  it('speaks the paused text', () => {
    speak('hello world');
    pause();
    vi.clearAllMocks();
    resume();
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'hello world',
      expect.anything(),
    );
    expect(isPaused()).toBe(false);
  });

  it('announces "Nothing to resume." and does not replay stale content when nothing is paused', () => {
    resume(); // never spoke or paused anything
    expect(mockTTS.stop).toHaveBeenCalledOnce();
    expect(mockTTS.speak).toHaveBeenCalledOnce();
    expect(mockTTS.speak).toHaveBeenCalledWith('Nothing to resume.', expect.anything());
  });

  it('a later speak() abandoning a paused utterance means a subsequent resume() has nothing to resume', () => {
    speak('first');
    pause();
    speak('second'); // abandons "first" — no longer paused
    vi.clearAllMocks();

    resume();
    expect(mockTTS.speak).toHaveBeenCalledWith('Nothing to resume.', expect.anything());
    expect(mockTTS.speak).not.toHaveBeenCalledWith('first', expect.anything());
  });

  it('normal pause then resume with no interruption still resumes from the correct segment (no regression)', () => {
    speak('First sentence. Second sentence. Third sentence.');
    fireEnd(0); // advance to segment 2
    pause();
    vi.clearAllMocks();

    resume();
    expect(mockTTS.speak).toHaveBeenCalledOnce();
    expect(mockTTS.speak).toHaveBeenCalledWith('Second sentence.', expect.anything());
    expect(isPaused()).toBe(false);
  });
});

// ── Segment-based pause/resume (Part 2) ───────────────────────────────────────

// Helper: fire the onEvent callback chrome.tts.speak was given on a given call.
function fireEnd(callIndex: number) {
  const [, opts] = mockTTS.speak.mock.calls[callIndex] as [string, { onEvent: (ev: { type: string }) => void }];
  opts.onEvent({ type: 'end' });
}

describe('segment chaining', () => {
  it('splits a multi-sentence response and speaks segment 1 first', () => {
    speak('First sentence. Second sentence. Third sentence.');
    expect(mockTTS.speak).toHaveBeenCalledTimes(1);
    expect(mockTTS.speak).toHaveBeenCalledWith('First sentence.', expect.anything());
  });

  it('automatically chains to the next segment when one ends, sounding like one utterance', () => {
    speak('First sentence. Second sentence. Third sentence.');
    fireEnd(0);
    expect(mockTTS.speak).toHaveBeenCalledTimes(2);
    expect(mockTTS.speak).toHaveBeenLastCalledWith('Second sentence.', expect.anything());

    fireEnd(1);
    expect(mockTTS.speak).toHaveBeenCalledTimes(3);
    expect(mockTTS.speak).toHaveBeenLastCalledWith('Third sentence.', expect.anything());
  });

  it('stops being "speaking" only after the LAST segment ends', () => {
    speak('First sentence. Second sentence.');
    fireEnd(0);
    expect(isSpeaking()).toBe(true); // still going — second segment
    fireEnd(1);
    expect(isSpeaking()).toBe(false); // that was the last one
  });

  it('a single-sentence (or no-punctuation) text is still one segment — no regression for short responses', () => {
    speak('hello world');
    expect(mockTTS.speak).toHaveBeenCalledTimes(1);
    expect(mockTTS.speak).toHaveBeenCalledWith('hello world', expect.anything());
    fireEnd(0);
    expect(isSpeaking()).toBe(false);
    expect(mockTTS.speak).toHaveBeenCalledTimes(1); // no further chaining
  });
});

describe('pause/resume picks up near the segment it left off on', () => {
  it('pausing after segment 1 ends, then resuming, speaks segment 2 — not segment 1 or the full text', () => {
    speak('First sentence. Second sentence. Third sentence.');
    fireEnd(0); // segment 1 finishes, segment 2 begins automatically
    expect(mockTTS.speak).toHaveBeenLastCalledWith('Second sentence.', expect.anything());

    pause(); // pause while segment 2 is playing
    vi.clearAllMocks();
    resume();

    expect(mockTTS.speak).toHaveBeenCalledTimes(1);
    expect(mockTTS.speak).toHaveBeenCalledWith('Second sentence.', expect.anything());
  });

  it('continues chaining through the remaining segments after a mid-utterance resume', () => {
    speak('First sentence. Second sentence. Third sentence.');
    fireEnd(0);
    pause();
    resume();
    fireEnd(mockTTS.speak.mock.calls.length - 1); // segment 2 ends
    expect(mockTTS.speak).toHaveBeenLastCalledWith('Third sentence.', expect.anything());
    expect(isSpeaking()).toBe(true);
  });

  it('a stale onEvent from a segment that was stopped/paused does not continue the chain', () => {
    speak('First sentence. Second sentence.');
    const staleOnEvent = (mockTTS.speak.mock.calls[0] as [string, { onEvent: (ev: { type: string }) => void }])[1].onEvent;
    pause(); // invalidates the in-flight callback for segment 1
    vi.clearAllMocks();
    staleOnEvent({ type: 'end' }); // fires late, as if chrome.tts hadn't noticed the stop yet
    expect(mockTTS.speak).not.toHaveBeenCalled(); // must not resume/chain on its own
  });
});

describe('stop() fully resets segment state', () => {
  it('a subsequent speak() starts clean (segment 1, not a stale continuation)', () => {
    speak('First sentence. Second sentence. Third sentence.');
    fireEnd(0);
    stop();
    vi.clearAllMocks();

    speak('New response. With two sentences.');
    expect(mockTTS.speak).toHaveBeenCalledTimes(1);
    expect(mockTTS.speak).toHaveBeenCalledWith('New response.', expect.anything());
  });

  it('resume() after stop() announces "Nothing to resume." (not paused, nothing replayed)', () => {
    speak('hello');
    stop();
    vi.clearAllMocks();
    resume();
    expect(mockTTS.speak).toHaveBeenCalledWith('Nothing to resume.', expect.anything());
    expect(mockTTS.speak).not.toHaveBeenCalledWith('hello', expect.anything());
  });
});

// ── fallback timer (missing 'end' event recovery) ─────────────────────────────
// chrome.tts's 'end' event is real-world unreliable on some OS/voice combos —
// it can silently never arrive even though the speak() call succeeded. Without
// a fallback, the segment chain stalls forever (stuck "Speaking..." indicator,
// responses cut off after one sentence). These tests simulate onEvent never
// firing at all and confirm the chain recovers on its own.

describe('fallback timer when onEvent never fires', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('advances to the next segment after the estimated duration elapses with no onEvent at all', () => {
    speak('First sentence. Second sentence.');
    expect(mockTTS.speak).toHaveBeenCalledTimes(1);
    expect(mockTTS.speak).toHaveBeenCalledWith('First sentence.', expect.anything());

    // No onEvent ever fires for this call — advance just past this segment's
    // fallback window (not the next one's, so we can observe the mid-chain state).
    vi.advanceTimersByTime(3000);

    expect(mockTTS.speak).toHaveBeenCalledTimes(2);
    expect(mockTTS.speak).toHaveBeenLastCalledWith('Second sentence.', expect.anything());
    expect(isSpeaking()).toBe(true); // still going — second segment
  });

  it('resets _speaking to false via the fallback when the LAST segment never gets an onEvent', () => {
    speak('Only sentence.');
    expect(mockTTS.speak).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60000);

    expect(isSpeaking()).toBe(false);
    expect(mockTTS.speak).toHaveBeenCalledTimes(1); // nothing left to chain to
  });

  it('does not double-advance if a real end event arrives shortly after the fallback already fired', () => {
    speak('First sentence. Second sentence.');
    vi.advanceTimersByTime(60000); // fallback fires, advances to segment 2
    expect(mockTTS.speak).toHaveBeenCalledTimes(2);

    // A late, genuine 'end' for segment 1 arrives after the fallback already moved on.
    const staleOnEvent = (mockTTS.speak.mock.calls[0] as [string, { onEvent: (ev: { type: string }) => void }])[1].onEvent;
    staleOnEvent({ type: 'end' });

    expect(mockTTS.speak).toHaveBeenCalledTimes(2); // no extra call triggered
  });

  it('a real end event arriving before the fallback window cancels the fallback (no duplicate advance)', () => {
    speak('First sentence. Second sentence.');
    const [, opts] = mockTTS.speak.mock.calls[0] as [string, { onEvent: (ev: { type: string }) => void }];
    opts.onEvent({ type: 'end' }); // real event arrives promptly
    expect(mockTTS.speak).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(60000); // fallback for segment 1 would fire here if not guarded

    expect(mockTTS.speak).toHaveBeenCalledTimes(2); // still just the one chain step
  });

  it('a stopped/paused segment does not get advanced by its own stale fallback timer', () => {
    speak('First sentence. Second sentence.');
    stop();
    vi.clearAllMocks();

    vi.advanceTimersByTime(60000);

    expect(mockTTS.speak).not.toHaveBeenCalled(); // fallback recognizes the stale token and no-ops
  });
});

// ── setRate ───────────────────────────────────────────────────────────────────

describe('setRate', () => {
  it('updates the rate WITHOUT interrupting speech in progress', () => {
    speak('hello');
    vi.clearAllMocks();
    setRate(1.8);
    expect(getRate()).toBe(1.8);
    // Must NOT stop or restart whatever is currently playing.
    expect(mockTTS.stop).not.toHaveBeenCalled();
    expect(mockTTS.speak).not.toHaveBeenCalled();
    expect(isSpeaking()).toBe(true);
  });

  it('the new rate applies starting with the next speak() call', () => {
    speak('hello');
    setRate(1.8);
    vi.clearAllMocks();
    speak('next response');
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'next response',
      expect.objectContaining({ rate: 1.8 }),
    );
  });

  it('updates rate without restarting when not speaking', () => {
    setRate(0.7);
    expect(getRate()).toBe(0.7);
    expect(mockTTS.speak).not.toHaveBeenCalled();
  });
});

// ── setEnabled ────────────────────────────────────────────────────────────────

describe('setEnabled', () => {
  it('disabling stops active speech', () => {
    speak('hello');
    vi.clearAllMocks();
    setEnabled(false);
    expect(mockTTS.stop).toHaveBeenCalled();
    expect(isEnabled()).toBe(false);
  });

  it('re-enabling allows subsequent speak() calls', () => {
    setEnabled(false);
    setEnabled(true);
    speak('now audible');
    expect(mockTTS.speak).toHaveBeenCalled();
  });
});

// ── loadPrefs ─────────────────────────────────────────────────────────────────

describe('loadPrefs', () => {
  it('applies stored rate and pitch', async () => {
    mockStorage.get.mockImplementationOnce((_keys: unknown, cb: (r: Record<string, unknown>) => void) => {
      cb({ tts_rate: 2.0, tts_pitch: 0.9 });
    });
    await loadPrefs();
    expect(getRate()).toBe(2.0);
  });

  it('ignores missing keys gracefully', async () => {
    await loadPrefs(); // storage mock returns {} by default
    expect(getRate()).toBe(1.0); // default unchanged
  });
});

// ── saveRate ──────────────────────────────────────────────────────────────────

describe('saveRate', () => {
  it('persists rate to storage', () => {
    saveRate(1.6);
    expect(mockStorage.set).toHaveBeenCalledWith(
      { tts_rate: 1.6 },
      expect.any(Function),
    );
    expect(getRate()).toBe(1.6);
  });

  it('updates the rate WITHOUT interrupting speech in progress', () => {
    speak('hello');
    vi.clearAllMocks();
    saveRate(1.6);
    expect(mockTTS.stop).not.toHaveBeenCalled();
    expect(mockTTS.speak).not.toHaveBeenCalled();
    expect(isSpeaking()).toBe(true);
  });
});
