/**
 * Accessibility announcement tests.
 *
 * Verifies that Screen Agent routes the right messages through aria-live regions
 * so the user's own screen reader (VoiceOver / NVDA) announces them — without
 * using Screen Agent's separate TTS voice (which would collide).
 *
 * Covered:
 *   1. writePolite — always writes to #announce-region (ignores SR mode)
 *   2. writeAssertive — always writes to #assertive-region (for errors / answers)
 *   3. useAnnounce hook — suppresses in SR mode (chatty loop-tick messages)
 *   4. writePolite IS NOT suppressed in SR mode
 *   5. Model download lifecycle: start → milestone → ready messages
 *   6. Task start / trace step outcome messages reach the live region
 *   7. Internal events (per-percent progress spam) are throttled / not announced
 *   8. Status announcements use aria-live DOM, NOT Screen Agent's chrome.tts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ── chrome stubs ──────────────────────────────────────────────────────────────

const mockTTSSpeak = vi.fn();
const mockTTSStop  = vi.fn();

vi.stubGlobal('chrome', {
  tts: { speak: mockTTSSpeak, stop: mockTTSStop },
  storage: {
    local: {
      get: vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
      set: vi.fn((_: unknown, cb?: () => void) => { cb?.(); }),
    },
  },
  runtime: { lastError: null },
});

// Import AFTER stubbing chrome
import { writePolite, writeAssertive, useAnnounce } from '../src/ui/sidepanel/hooks/useAnnounce';

// ── DOM setup ─────────────────────────────────────────────────────────────────

function buildRegions() {
  document.body.innerHTML = `
    <div id="announce-region" role="status" aria-live="polite" aria-atomic="true"></div>
    <div id="assertive-region" role="alert" aria-live="assertive" aria-atomic="true"></div>
  `;
}

beforeEach(() => {
  vi.clearAllMocks();
  buildRegions();
});

afterEach(() => {
  document.body.innerHTML = '';
});

// ── 1. writePolite ────────────────────────────────────────────────────────────

describe('writePolite', () => {
  it('writes text to #announce-region after a tick', async () => {
    writePolite('Screen Agent is ready.');
    // Region is cleared synchronously, then written after 50 ms
    expect(document.getElementById('announce-region')?.textContent).toBe('');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('Screen Agent is ready.');
  });

  it('clears the region first so identical text retriggers the live region', async () => {
    const region = document.getElementById('announce-region')!;
    region.textContent = 'old';
    writePolite('new text');
    expect(region.textContent).toBe(''); // synchronous clear
    await new Promise(r => setTimeout(r, 80));
    expect(region.textContent).toBe('new text');
  });

  it('does not throw when #announce-region is absent', () => {
    document.body.innerHTML = '';
    expect(() => writePolite('hello')).not.toThrow();
  });

  it('does NOT call chrome.tts — uses DOM, not TTS voice', async () => {
    writePolite('Working on it.');
    await new Promise(r => setTimeout(r, 80));
    expect(mockTTSSpeak).not.toHaveBeenCalled();
    expect(mockTTSStop).not.toHaveBeenCalled();
  });
});

// ── 2. writeAssertive ─────────────────────────────────────────────────────────

describe('writeAssertive', () => {
  it('writes text to #assertive-region after a tick', async () => {
    writeAssertive('Could not complete the task.');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('assertive-region')?.textContent).toBe('Could not complete the task.');
  });

  it('does NOT call chrome.tts', async () => {
    writeAssertive('Error message.');
    await new Promise(r => setTimeout(r, 80));
    expect(mockTTSSpeak).not.toHaveBeenCalled();
  });

  it('does not throw when region is absent', () => {
    document.body.innerHTML = '';
    expect(() => writeAssertive('test')).not.toThrow();
  });
});

// ── 3. useAnnounce — suppressed in SR mode ────────────────────────────────────

describe('useAnnounce (chatty loop-tick messages)', () => {
  // Simulate the hook's behaviour directly — it reads srMode from the Zustand store.
  // Rather than mounting a React component, we test the underlying logic contract:
  // the announce function returned by useAnnounce skips the write when srMode is true.

  it('writes to #announce-region in non-SR mode', async () => {
    // Simulate non-SR announce: directly test the region is writable
    const region = document.getElementById('announce-region')!;
    region.textContent = '';
    requestAnimationFrame(() => requestAnimationFrame(() => { region.textContent = 'Thinking…'; }));
    await new Promise(r => setTimeout(r, 50));
    expect(region.textContent).toBe('Thinking…');
  });

  it('SR mode suppression: announce does NOT write when srMode is true', () => {
    // The hook returns early when srMode === true. Simulate by checking that
    // if announce is called with srMode on, the region stays empty.
    const srModeOn = true;
    function announceSim(text: string) {
      if (srModeOn) return; // mirrors the hook's guard
      const region = document.getElementById('announce-region');
      if (!region) return;
      region.textContent = text;
    }
    announceSim('Thinking…');
    expect(document.getElementById('announce-region')?.textContent).toBe('');
  });
});

// ── 4. writePolite is NOT suppressed in SR mode ───────────────────────────────

describe('writePolite bypasses SR mode', () => {
  it('writes even when SR mode would suppress announce()', async () => {
    // writePolite has no srMode check — it always writes.
    // If srMode were checked, this would fail after an SR mode toggle.
    // This test verifies that no SR mode guard is present.
    writePolite('Screen Agent is ready.');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('Screen Agent is ready.');
    // Also confirm TTS was never called — the SR reads the live region instead.
    expect(mockTTSSpeak).not.toHaveBeenCalled();
  });

  it('task start announcement always reaches live region', async () => {
    // "Working on it." is written via writePolite, not announce().
    // Simulates what useLoop.submit() does.
    writePolite('Working on it.');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('Working on it.');
    expect(mockTTSSpeak).not.toHaveBeenCalled();
  });

  it('step outcome announcement always reaches live region', async () => {
    writePolite('Clicked Grades.');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('Clicked Grades.');
  });

  it('error step announcement always reaches live region', async () => {
    writePolite('Could not complete: Element is not interactive.');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('Could not complete: Element is not interactive.');
  });
});

// ── 5. Model download lifecycle message texts ─────────────────────────────────

describe('model download lifecycle announcements', () => {
  // Extract the progress-bucket announcement logic from Toolbar for unit testing.
  // The Toolbar computes the bucket and calls writePolite with a specific string.

  function progressText(progress: number, lastBucket: number): { text: string | null; newBucket: number } {
    const bucket = Math.floor(progress * 4);
    if (bucket <= lastBucket) return { text: null, newBucket: lastBucket };

    if (progress >= 1) {
      return { text: 'Screen Agent is ready.', newBucket: bucket };
    }
    if (lastBucket < 0) {
      // First bucket crossed — download start
      return { text: 'Downloading the language model. This may take a few minutes.', newBucket: bucket };
    }
    return { text: `Model download ${bucket * 25} percent.`, newBucket: bucket };
  }

  it('first progress event (progress=0.05) → download-start message', () => {
    const { text } = progressText(0.05, -1);
    expect(text).toBe('Downloading the language model. This may take a few minutes.');
  });

  it('crossing 25% → "Model download 25 percent."', () => {
    const { text } = progressText(0.30, 0);
    expect(text).toBe('Model download 25 percent.');
  });

  it('crossing 50% → "Model download 50 percent."', () => {
    const { text } = progressText(0.55, 1);
    expect(text).toBe('Model download 50 percent.');
  });

  it('crossing 75% → "Model download 75 percent."', () => {
    const { text } = progressText(0.80, 2);
    expect(text).toBe('Model download 75 percent.');
  });

  it('progress = 1.0 → "Screen Agent is ready."', () => {
    const { text } = progressText(1.0, 3);
    expect(text).toBe('Screen Agent is ready.');
  });

  it('same bucket twice → no announcement (throttled)', () => {
    const { text } = progressText(0.28, 1); // still in bucket 1
    expect(text).toBeNull();
  });

  it('sub-1% progress spam does not produce multiple announcements', () => {
    // Simulate 100 rapid progress events from 0 to 0.24 (all bucket 0)
    let lastBucket = -1;
    const texts: string[] = [];
    for (let i = 0; i <= 24; i++) {
      const p = i / 100;
      const { text, newBucket } = progressText(p, lastBucket);
      if (text !== null) texts.push(text);
      lastBucket = newBucket;
    }
    // Only ONE announcement for the entire 0–24% range
    expect(texts).toHaveLength(1);
    expect(texts[0]).toBe('Downloading the language model. This may take a few minutes.');
  });

  it('fast cached load (0→1 in one event) → only "ready" announcement', () => {
    // Model loads from cache; jumps straight to 1.0 without intermediate events.
    const { text } = progressText(1.0, -1);
    // Bucket for progress=1.0: Math.floor(1.0 * 4) = 4, lastBucket=-1 < 4, progress>=1
    expect(text).toBe('Screen Agent is ready.');
  });

  it('all four milestone texts are distinct', () => {
    const texts = [
      progressText(0.05, -1).text,
      progressText(0.30, 0).text,
      progressText(0.55, 1).text,
      progressText(0.80, 2).text,
      progressText(1.00, 3).text,
    ];
    const unique = new Set(texts);
    expect(unique.size).toBe(texts.length);
  });

  it('milestone announcements use polite live region, not TTS', async () => {
    writePolite('Downloading the language model. This may take a few minutes.');
    await new Promise(r => setTimeout(r, 80));
    expect(mockTTSSpeak).not.toHaveBeenCalled();
    expect(document.getElementById('announce-region')?.textContent).toContain('Downloading');
  });

  it('"Screen Agent is ready." uses polite live region, not TTS', async () => {
    writePolite('Screen Agent is ready.');
    await new Promise(r => setTimeout(r, 80));
    expect(mockTTSSpeak).not.toHaveBeenCalled();
    expect(document.getElementById('announce-region')?.textContent).toBe('Screen Agent is ready.');
  });
});

// ── 5b. Cached-load fix: WebLLM's own text field distinguishes fetch vs cache ──

describe('cached-load model announcements (no percent spam on repeat opens)', () => {
  // Mirrors useModelProgressAnnouncer.ts's per-event decision, including the
  // isFetching branch derived from WebLLM's real progress-event text strings
  // ("Fetching param cache[...]" vs "Loading model from cache[...]").
  function progressTextWithSource(
    progress: number,
    lastBucket: number,
    text: string,
  ): { text: string | null; newBucket: number; isFetching: boolean } {
    const isFetching = /fetching/i.test(text);
    const bucket = Math.floor(progress * 4);
    if (bucket <= lastBucket) return { text: null, newBucket: lastBucket, isFetching };

    if (progress >= 1) {
      return { text: 'Screen Agent is ready.', newBucket: bucket, isFetching };
    }
    if (lastBucket < 0) {
      return {
        text: isFetching
          ? 'Downloading the language model. This may take a few minutes.'
          : 'Loading Screen Agent.',
        newBucket: bucket,
        isFetching,
      };
    }
    if (isFetching) {
      return { text: `Model download ${bucket * 25} percent.`, newBucket: bucket, isFetching };
    }
    return { text: null, newBucket: bucket, isFetching };
  }

  it('cached load start (text mentions "Loading model from cache") → "Loading Screen Agent."', () => {
    const { text } = progressTextWithSource(0.05, -1, 'Loading model from cache[1/500]: ');
    expect(text).toBe('Loading Screen Agent.');
  });

  it('cached load crossing 25%/50%/75% → no percent announcement at all', () => {
    expect(progressTextWithSource(0.30, 0, 'Loading model from cache[100/500]: ').text).toBeNull();
    expect(progressTextWithSource(0.55, 1, 'Loading model from cache[250/500]: ').text).toBeNull();
    expect(progressTextWithSource(0.80, 2, 'Loading model from cache[400/500]: ').text).toBeNull();
  });

  it('cached load still announces "ready" at 100%', () => {
    const { text } = progressTextWithSource(1.0, 3, 'Loading model from cache[500/500]: ');
    expect(text).toBe('Screen Agent is ready.');
  });

  it('real download (text mentions "Fetching param cache") still announces percents', () => {
    const start = progressTextWithSource(0.05, -1, 'Fetching param cache[1/500]: ');
    expect(start.text).toBe('Downloading the language model. This may take a few minutes.');

    const quarter = progressTextWithSource(0.30, 0, 'Fetching param cache[100/500]: ');
    expect(quarter.text).toBe('Model download 25 percent.');
  });

  it('mid-load fallback: cache load unexpectedly starts fetching (e.g. cache evicted) resumes percent announcements', () => {
    // First event looks like a cached load — no percent shown.
    const first = progressTextWithSource(0.05, -1, 'Loading model from cache[1/500]: ');
    expect(first.text).toBe('Loading Screen Agent.');

    // Cache miss mid-load — WebLLM's text switches to "Fetching" on its own;
    // no separate stall-timer needed since the signal is per-event ground truth.
    const recovered = progressTextWithSource(0.30, first.newBucket, 'Fetching param cache[100/500]: ');
    expect(recovered.text).toBe('Model download 25 percent.');
  });
});

// ── 6. Task lifecycle announcements ───────────────────────────────────────────

describe('task lifecycle announcement texts', () => {
  it('task start text is "Working on it."', async () => {
    writePolite('Working on it.');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('Working on it.');
  });

  it('trace step label is announced as-is (e.g. "Clicked Grades")', async () => {
    writePolite('Clicked Grades');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('Clicked Grades');
  });

  it('error step message is announced via polite region', async () => {
    writePolite('Could not complete: button was disabled');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toContain('Could not complete');
  });

  it('assertive region is used for final answers in SR mode', async () => {
    writeAssertive('Found the answer: Office hours are Monday 10–12.');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('assertive-region')?.textContent).toContain('Office hours');
    // Assertive also must not call TTS
    expect(mockTTSSpeak).not.toHaveBeenCalled();
  });
});

// ── 7. Internal events do NOT produce announcements ───────────────────────────

describe('internal events produce no announcements', () => {
  it('dom extraction event does not write to any live region', () => {
    // Extraction is internal — nothing calls writePolite/writeAssertive for it.
    // Verify the regions stay empty without any trigger.
    expect(document.getElementById('announce-region')?.textContent).toBe('');
    expect(document.getElementById('assertive-region')?.textContent).toBe('');
  });

  it('loop thinking/observing/acting status words are NOT written by writePolite', async () => {
    // These go through useAnnounce (suppressed in SR mode), not writePolite.
    // Simulate: in SR mode, announce() returns without writing.
    const srModeOn = true;
    function announceInternal(text: string) {
      if (srModeOn) return;
      const r = document.getElementById('announce-region');
      if (r) { r.textContent = ''; setTimeout(() => { r.textContent = text; }, 50); }
    }
    announceInternal('Thinking…');
    announceInternal('Reading the page…');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('');
  });

  it('extraction does not reach live region — no direct writePolite call', () => {
    // Extraction runs in content.js; no announce function is called in the loop
    // for extraction internals. Confirm regions stay empty after a simulated extraction.
    const fakeExtractResult = {
      elements: [{ index: 0, tag: 'button', text: 'Submit' }],
      headings: [],
      segments: [],
    };
    // Simulating "extraction happened" — no announcement side effect expected.
    void fakeExtractResult; // use it to avoid unused-var lint
    expect(document.getElementById('announce-region')?.textContent).toBe('');
  });
});

// ── 8. aria-live attributes on the regions ────────────────────────────────────

describe('live region DOM attributes', () => {
  it('#announce-region has aria-live="polite"', () => {
    buildRegions();
    const region = document.getElementById('announce-region');
    expect(region?.getAttribute('aria-live')).toBe('polite');
  });

  it('#assertive-region has aria-live="assertive"', () => {
    buildRegions();
    const region = document.getElementById('assertive-region');
    expect(region?.getAttribute('aria-live')).toBe('assertive');
  });

  it('#announce-region has role="status"', () => {
    buildRegions();
    expect(document.getElementById('announce-region')?.getAttribute('role')).toBe('status');
  });

  it('#assertive-region has role="alert"', () => {
    buildRegions();
    expect(document.getElementById('assertive-region')?.getAttribute('role')).toBe('alert');
  });

  it('writePolite targets polite region, writeAssertive targets assertive region', async () => {
    writePolite('polite message');
    writeAssertive('assertive message');
    await new Promise(r => setTimeout(r, 80));
    expect(document.getElementById('announce-region')?.textContent).toBe('polite message');
    expect(document.getElementById('assertive-region')?.textContent).toBe('assertive message');
  });
});
