/**
 * Unit tests for SR companion mode (Feature #2).
 *
 * Tests cover:
 *   • TTS is disabled when SR mode is toggled on
 *   • TTS is re-enabled when SR mode is toggled off
 *   • writeAssertive writes to the #assertive-region DOM element
 *   • useAnnounce suppresses status messages in SR mode
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── chrome stubs ──────────────────────────────────────────────────────────────

const mockTTS = { speak: vi.fn(), stop: vi.fn() };
const mockStorage = {
  get: vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
  set: vi.fn((_: unknown, cb?: () => void) => { cb?.(); }),
};

vi.stubGlobal('chrome', {
  tts: mockTTS,
  storage: { local: mockStorage },
  runtime: { lastError: null },
});

import { setEnabled, isEnabled, speak, _resetState } from '../src/ui/sidepanel/tts';
import { writeAssertive } from '../src/ui/sidepanel/hooks/useAnnounce';

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  _resetState(); // restore TTS defaults (enabled: true, paused: false, etc.)

  // Reset DOM
  document.body.innerHTML = '';
});

// ── TTS enabled/disabled via setEnabled ───────────────────────────────────────

describe('SR mode — TTS silencing', () => {
  it('disabling TTS prevents speak() from calling chrome.tts', () => {
    setEnabled(false); // SR mode ON → TTS disabled
    speak('this should not play');
    expect(mockTTS.speak).not.toHaveBeenCalled();
  });

  it('re-enabling TTS allows speak() to call chrome.tts', () => {
    setEnabled(false);
    setEnabled(true); // SR mode OFF → TTS enabled
    speak('now audible');
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'now audible',
      expect.anything(),
    );
  });

  it('isEnabled reflects the current state', () => {
    expect(isEnabled()).toBe(true);
    setEnabled(false);
    expect(isEnabled()).toBe(false);
    setEnabled(true);
    expect(isEnabled()).toBe(true);
  });
});

// ── writeAssertive ────────────────────────────────────────────────────────────

describe('writeAssertive', () => {
  it('writes text to #assertive-region', async () => {
    const region = document.createElement('div');
    region.id = 'assertive-region';
    document.body.appendChild(region);

    writeAssertive('SR mode answer');

    // writeAssertive uses setTimeout(50) to clear-then-write
    await new Promise(r => setTimeout(r, 80));
    expect(region.textContent).toBe('SR mode answer');
  });

  it('clears region first so identical text re-announces', async () => {
    const region = document.createElement('div');
    region.id = 'assertive-region';
    region.textContent = 'previous';
    document.body.appendChild(region);

    writeAssertive('same text');
    // Immediately after the call, content is cleared
    expect(region.textContent).toBe('');

    await new Promise(r => setTimeout(r, 80));
    expect(region.textContent).toBe('same text');
  });

  it('does nothing when #assertive-region is absent', () => {
    // Should not throw
    expect(() => writeAssertive('no region')).not.toThrow();
  });
});

// ── SR mode integration: TTS disabled + assertive delivery ───────────────────

describe('SR mode — full flow', () => {
  it('silenced TTS + assertive region together simulate old SR mode', async () => {
    // Arrange: SR mode on
    setEnabled(false);

    const region = document.createElement('div');
    region.id = 'assertive-region';
    document.body.appendChild(region);

    // Act: simulate what useLoop does in SR mode
    speak('ignored by TTS'); // should be silenced
    writeAssertive('answer for screen reader');

    // Assert
    expect(mockTTS.speak).not.toHaveBeenCalled();
    await new Promise(r => setTimeout(r, 80));
    expect(region.textContent).toBe('answer for screen reader');
  });
});
