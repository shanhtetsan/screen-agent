// TTS module — chrome.tts wrapper for the Screen Agent side panel.
//
// Invariants (same as old tts.js, proven in production):
//   • enqueue: false always — queued utterances bypass the pause/resume state machine
//   • chrome.tts.stop() always called before speak() — never queue, stop button always works
//
// Segment-level playback (Part 2): chrome.tts has no native pause/resume, and
// switching to window.speechSynthesis to get one isn't viable — Chromium has
// a well-documented bug where speechSynthesis silently stops after ~15s on
// longer text unless chunked, which would trade "restarts from the
// beginning" for "randomly stops mid-answer". Instead, speak() splits text
// into sentence-ish segments and chains them automatically (sounds like one
// continuous utterance, same as before). pause() remembers which segment was
// playing; resume() picks up from that segment instead of the very start.

let _rate = 1.0;
let _pitch = 1.0;
let _enabled = true;
let _speaking = false;
let _paused = false;

let _segments: string[] = [];
let _segmentIndex = 0;
// Segment to resume from — captured at pause() time.
let _pausedSegmentIndex = 0;
// Bumped on every stop()/pause()/speak()/announce() so a chrome.tts onEvent
// callback belonging to a superseded utterance can recognize it's stale and
// avoid continuing the segment chain (e.g. after an explicit stop/pause).
let _playToken = 0;

function segmentText(text: string): string[] {
  const parts = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts : [text];
}

// TEMPORARY diagnostic logging — investigating a stuck "Speaking..." indicator
// reported at boot/onboarding. Remove once root cause is confirmed and fixed.
function ttsDebug(msg: string, extra?: Record<string, unknown>): void {
  const ts = Date.now();
  // eslint-disable-next-line no-console
  console.log(`[TTS_DEBUG ${ts}] ${msg}`, extra ?? '');
}

// TEMPORARY — per-session tally of how each segment actually resolved: a real
// chrome.tts 'end'/'error'/'cancelled' event, vs. the fallback timer having to
// step in because no such event ever arrived. A real-onEvent ratio far below
// what the earlier sandbox testing showed (100%) would mean the "Speaking..."
// UI state is now driven mostly by a guessed duration rather than actual
// playback completion — logged on every resolution so it can be read off a
// live session's console instead of only inferred after the fact.
let _sessionRealEventResolutions = 0;
let _sessionFallbackResolutions = 0;

function logSessionRatio(): void {
  const total = _sessionRealEventResolutions + _sessionFallbackResolutions;
  const fallbackPct = total > 0 ? ((_sessionFallbackResolutions / total) * 100).toFixed(1) : '0.0';
  ttsDebug('session resolution ratio', {
    realEvent: _sessionRealEventResolutions,
    fallback: _sessionFallbackResolutions,
    total,
    fallbackPct: `${fallbackPct}%`,
  });
}

// chrome.tts's 'end' event is real-world unreliable on some OS/voice
// combinations — confirmed via [TTS_DEBUG] logging that it can silently never
// arrive, even though 'start' fires fine. Since the segment chain only ever
// advances (or resets _speaking) on 'end'/'error'/'cancelled', a missing 'end'
// stalls playback permanently: the stuck "Speaking..." indicator and responses
// that cut off after one sentence. estimateSegmentDurationMs gives each segment
// a generous fallback window — based on word count, not a flat timeout, since
// segments vary from a few words to a full sentence — so the chain can recover
// on its own when the real event never shows up.
function estimateSegmentDurationMs(text: string, rate: number): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length || 1;
  const effectiveRate = rate > 0 ? rate : 1;
  const wordsPerMinute = 150 * effectiveRate; // rough average speaking rate; chrome.tts rate is a multiplier
  const speakingMs = (words / wordsPerMinute) * 60000;
  const buffered = speakingMs * 1.75 + 1500; // generous margin for inter-word/sentence pauses
  return Math.max(3000, buffered);
}

function speakSegmentAt(index: number, token: number): void {
  _segmentIndex = index;
  const text = _segments[index];
  const fallbackMs = estimateSegmentDurationMs(text, _rate);
  ttsDebug('chrome.tts.speak() called', {
    index,
    token,
    textLength: text.length,
    textSnippet: text.slice(0, 60),
    fallbackMs,
  });

  let eventReceived = false;
  // Guards against both the real onEvent and the fallback timer resolving the
  // same segment twice (e.g. a real 'end' arrives just after the fallback
  // already fired, or vice versa).
  let resolved = false;

  function resolveSegment(reason: string): void {
    if (resolved) return;
    if (token !== _playToken) return; // superseded by a later stop/pause/speak
    resolved = true;
    if (reason === 'fallback timer') {
      _sessionFallbackResolutions++;
    } else {
      _sessionRealEventResolutions++;
    }
    logSessionRatio();
    if (_segmentIndex + 1 < _segments.length) {
      speakSegmentAt(_segmentIndex + 1, token);
    } else {
      _speaking = false;
      ttsDebug('_speaking set to false (chain complete)', { index, token, reason });
    }
  }

  chrome.tts.speak(text, {
    rate: _rate,
    pitch: _pitch,
    enqueue: false,
    onEvent(ev) {
      eventReceived = true;
      const stale = token !== _playToken;
      ttsDebug('onEvent fired', {
        type: ev.type,
        index,
        token,
        currentPlayToken: _playToken,
        stale,
        errorMessage: (ev as { errorMessage?: string }).errorMessage,
      });
      if (stale) return; // superseded by a later stop/pause/speak — don't chain
      if (ev.type === 'end') {
        resolveSegment('end event');
      } else if (ev.type === 'error' || ev.type === 'cancelled') {
        if (resolved) return;
        resolved = true;
        _sessionRealEventResolutions++;
        logSessionRatio();
        _speaking = false;
        ttsDebug('_speaking set to false (error/cancelled)', { index, token });
      }
    },
  });

  setTimeout(() => {
    if (!eventReceived) {
      ttsDebug('NO onEvent received before fallback timer elapsed', { index, token, textSnippet: text.slice(0, 60), fallbackMs });
    }
    if (resolved) return; // real onEvent already handled this segment
    if (token !== _playToken) return; // superseded — nothing to recover
    ttsDebug('fallback timer engaged — treating as end (no end/error/cancelled event arrived in time)', { index, token, fallbackMs });
    resolveSegment('fallback timer');
  }, fallbackMs);
}

// ── Core speak/announce ───────────────────────────────────────────────────────

// speak() always speaks immediately — pause is scoped only to what was
// actually playing when paused, not a queue. If something was paused, calling
// speak() abandons/discards it (like switching podcast episodes), rather than
// deferring the new text until a later resume().
export function speak(text: string): void {
  ttsDebug('speak() called', { textLength: text.length, textSnippet: text.slice(0, 60), enabled: _enabled, paused: _paused, speakingBefore: _speaking });
  if (!_enabled) return;
  chrome.tts.stop();
  _playToken++;
  _speaking = true;
  _paused = false;
  _segments = segmentText(text);
  speakSegmentAt(0, _playToken);
}

// announce bypasses the _paused guard — used for mode-change confirmations that
// must always be heard regardless of pause state. Single segment: these are
// always short, so chaining isn't needed.
export function announce(text: string): void {
  ttsDebug('announce() called', { textLength: text.length, textSnippet: text.slice(0, 60), speakingBefore: _speaking });
  chrome.tts.stop();
  _playToken++;
  _speaking = true;
  _paused = false;
  _segments = [text];
  speakSegmentAt(0, _playToken);
}

// ── Playback controls ─────────────────────────────────────────────────────────

export function stop(): void {
  ttsDebug('stop() called', { speakingBefore: _speaking, playTokenBefore: _playToken });
  chrome.tts.stop();
  _playToken++; // invalidate any in-flight onEvent so it can't resume the chain
  _speaking = false;
  _paused = false;
  _segments = [];
  _segmentIndex = 0;
}

// Chrome TTS has no native pause API. Simulate by stopping and remembering
// which segment was playing; resume() re-speaks starting from that segment,
// not the beginning of the whole response.
export function pause(): void {
  if (!_speaking || _paused) return;
  chrome.tts.stop();
  _playToken++; // invalidate the in-flight onEvent so it can't resume the chain
  _speaking = false;
  _paused = true;
  _pausedSegmentIndex = _segmentIndex;
}

// If nothing is actually paused (never was, or a later speak() abandoned it),
// there is nothing to resume — announce that rather than silently no-op'ing
// (BLV users get no other signal that "continue" had no effect) and never
// replay stale content.
export function resume(): void {
  if (!_paused) {
    announce('Nothing to resume.');
    return;
  }
  _paused = false;

  if (_segments.length === 0) return; // nothing to resume
  _speaking = true;
  _playToken++;
  speakSegmentAt(_pausedSegmentIndex, _playToken);
}

// ── Rate / pitch / enable ─────────────────────────────────────────────────────

// Deliberately does NOT stop/restart current speech. Chrome TTS can't change
// rate mid-utterance, but restarting from the beginning was worse — it cut
// off whatever was playing, and the caller's own confirmation announcement
// (speak(), which also stops-then-speaks) cut it off a second time. The new
// rate simply takes effect starting with the next speak() call (or the next
// segment, once paused/resumed).
export function setRate(r: number): void {
  _rate = r;
}

export function setPitch(p: number): void {
  _pitch = p;
}

// Disabling stops any in-progress speech immediately.
export function setEnabled(enabled: boolean): void {
  if (!enabled) stop();
  _enabled = enabled;
}

// ── State getters ─────────────────────────────────────────────────────────────

export function isSpeaking(): boolean { return _speaking; }
export function isPaused(): boolean { return _paused; }
export function isEnabled(): boolean { return _enabled; }
export function getRate(): number { return _rate; }

// ── Persistence ───────────────────────────────────────────────────────────────

export function loadPrefs(): Promise<void> {
  return new Promise(resolve => {
    chrome.storage.local.get(['tts_rate', 'tts_pitch'], prefs => {
      if (chrome.runtime.lastError) { resolve(); return; }
      const p = prefs as Record<string, unknown>;
      if (typeof p.tts_rate === 'number') _rate = p.tts_rate;
      if (typeof p.tts_pitch === 'number') _pitch = p.tts_pitch;
      resolve();
    });
  });
}

// See setRate() above — no restart of current speech here either.
export function saveRate(r: number): void {
  _rate = r;
  chrome.storage.local.set({ tts_rate: r }, () => { /* ignore errors */ });
}

// ── Test helpers (exported only for unit tests) ───────────────────────────────
// resetState lets tests start from a known blank slate without constructing a new module.
export function _resetState(): void {
  _rate = 1.0;
  _pitch = 1.0;
  _enabled = true;
  _speaking = false;
  _paused = false;
  _segments = [];
  _segmentIndex = 0;
  _pausedSegmentIndex = 0;
  _playToken = 0;
}
