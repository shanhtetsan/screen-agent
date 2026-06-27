// TTS module — chrome.tts wrapper for the Screen Agent side panel.
//
// Invariants (same as old tts.js, proven in production):
//   • enqueue: false always — queued utterances bypass the pause/resume state machine
//   • chrome.tts.stop() always called before speak() — never queue, stop button always works
//   • pause = stop + store current text (_paused flag); resume = re-speak from start
//     Chrome TTS has no native mid-word pause; this restarts from the beginning of the sentence.

let _rate = 1.2;
let _pitch = 1.0;
let _enabled = true;
let _speaking = false;
let _paused = false;
let _currentText: string | null = null;
let _pausedText: string | null = null;

// ── Core speak/announce ───────────────────────────────────────────────────────

export function speak(text: string): void {
  if (!_enabled) return;
  if (_paused) {
    // Defer — resume() will pick this up and speak it
    _pausedText = text;
    return;
  }
  chrome.tts.stop();
  _speaking = true;
  _paused = false;
  _currentText = text;
  _pausedText = null;
  chrome.tts.speak(text, {
    rate: _rate,
    pitch: _pitch,
    enqueue: false,
    onEvent(ev) {
      if (ev.type === 'end' || ev.type === 'error' || ev.type === 'cancelled') {
        _speaking = false;
      }
    },
  });
}

// announce bypasses the _paused guard — used for mode-change confirmations that
// must always be heard regardless of pause state.
export function announce(text: string): void {
  chrome.tts.stop();
  _speaking = true;
  _paused = false;
  _currentText = text;
  _pausedText = null;
  chrome.tts.speak(text, {
    rate: _rate,
    enqueue: false,
    onEvent(ev) {
      if (ev.type === 'end' || ev.type === 'error' || ev.type === 'cancelled') {
        _speaking = false;
      }
    },
  });
}

// ── Playback controls ─────────────────────────────────────────────────────────

export function stop(): void {
  chrome.tts.stop();
  _speaking = false;
  _paused = false;
  _currentText = null;
  _pausedText = null;
}

// Chrome TTS has no native pause API. Simulate by stopping and storing text;
// resume() re-speaks from the start of the stored utterance.
export function pause(): void {
  if (!_speaking || _paused) return;
  _pausedText = _currentText;
  chrome.tts.stop();
  _speaking = false;
  _paused = true;
}

export function resume(): void {
  if (!_paused || !_pausedText) return;
  _paused = false;
  speak(_pausedText);
}

// ── Rate / pitch / enable ─────────────────────────────────────────────────────

export function setRate(r: number): void {
  _rate = r;
  // Chrome TTS cannot change rate mid-utterance — restart the current utterance
  if (_speaking && _currentText) {
    chrome.tts.stop();
    _speaking = false;
    speak(_currentText);
  }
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

export function saveRate(r: number): void {
  _rate = r;
  chrome.storage.local.set({ tts_rate: r }, () => { /* ignore errors */ });
  if (_speaking && _currentText) {
    chrome.tts.stop();
    _speaking = false;
    speak(_currentText);
  }
}

// ── Test helpers (exported only for unit tests) ───────────────────────────────
// resetState lets tests start from a known blank slate without constructing a new module.
export function _resetState(): void {
  _rate = 1.2;
  _pitch = 1.0;
  _enabled = true;
  _speaking = false;
  _paused = false;
  _currentText = null;
  _pausedText = null;
}
