// tts.js — Text-to-Speech helper using Chrome's built-in TTS API

let _rate = 1.2;
let _pitch = 1.0;
let _enabled = true;
let _speaking = false;
let _paused = false;
let _pendingText = null;

export function setRate(r) { _rate = r; }
export function setPitch(p) { _pitch = p; }
export function setEnabled(v) { _enabled = v; }
export function isSpeaking() { return _speaking; }
export function isPaused() { return _paused; }

export function speak(text, { interrupt = false } = {}) {
  if (!_enabled) return;
  if (_paused) {
    _pendingText = text;
    return;
  }
  if (interrupt) chrome.tts.stop();

  _speaking = true;
  _pendingText = null;
  chrome.tts.speak(text, {
    rate: _rate,
    pitch: _pitch,
    enqueue: !interrupt,
    onEvent(ev) {
      if (ev.type === 'end' || ev.type === 'error' || ev.type === 'cancelled') {
        _speaking = false;
      }
    },
  });
}

export function stop() {
  chrome.tts.stop();
  _speaking = false;
  _paused = false;
  _pendingText = null;
}

export function pause() {
  if (!_speaking || _paused) return;
  chrome.tts.stop();
  _paused = true;
  _speaking = false;
}

export function resume() {
  if (!_paused) return;
  _paused = false;
  if (_pendingText) {
    speak(_pendingText, { interrupt: true });
  }
}

export async function loadPrefs() {
  return new Promise(resolve => {
    chrome.storage.local.get(['tts_rate', 'tts_pitch', 'tts_enabled'], (prefs) => {
      if (prefs.tts_rate) _rate = prefs.tts_rate;
      if (prefs.tts_pitch) _pitch = prefs.tts_pitch;
      if (prefs.tts_enabled !== undefined) _enabled = prefs.tts_enabled;
      resolve();
    });
  });
}

export async function savePrefs() {
  chrome.storage.local.set({ tts_rate: _rate, tts_pitch: _pitch, tts_enabled: _enabled });
}