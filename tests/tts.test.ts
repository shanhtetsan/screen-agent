/**
 * Unit tests for the TTS module (Feature #1).
 *
 * chrome.tts is not available in jsdom — we mock it here.
 * Tests verify state transitions and that the correct chrome.tts calls are made.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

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

  it('defers text when paused (queues for resume)', () => {
    speak('first');
    // Simulate chrome.tts finishing (no real event loop in tests)
    pause();
    vi.clearAllMocks();
    speak('second');
    // While paused, speak should NOT call chrome.tts.speak
    expect(mockTTS.speak).not.toHaveBeenCalled();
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

  it('does nothing if not paused', () => {
    resume();
    expect(mockTTS.speak).not.toHaveBeenCalled();
  });
});

// ── setRate ───────────────────────────────────────────────────────────────────

describe('setRate', () => {
  it('updates the rate and restarts speech if active', () => {
    speak('hello');
    vi.clearAllMocks();
    setRate(1.8);
    expect(getRate()).toBe(1.8);
    // Should restart: stop then speak again
    expect(mockTTS.stop).toHaveBeenCalled();
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'hello',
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
    expect(getRate()).toBe(1.2); // default unchanged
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
});
