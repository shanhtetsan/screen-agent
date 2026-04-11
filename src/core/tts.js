// tts.js — Text-to-Speech helper using Chrome's built-in TTS API
// tts.js — Text-to-Speech helper using Chrome's built-in TTS API

// NOTE: Chrome's TTS API has no native pause/resume support.
// Pause is simulated by stopping playback and saving the current utterance
// in _pendingText. Resume re-speaks from the beginning of that utterance.
// This means mid-sentence pausing will restart from the beginning of the
// sentence, not the exact word where it stopped — a Chrome API limitation.
let _rate = 1.2;
let _pitch = 1.0;
let _enabled = true;
let _speaking = false;
let _paused = false;
let _pendingText = null;
let _currentText = null;

export function setRate(r) { _rate = r;
  // Chrome TTS API can't change rate mid-utterance - restart is only option
  // current text is saved by speak() so we know what to re-speak
  if(_speaking && _currentText){
    chrome.tts.stop();
    _speaking = false;
    speak(_currentText, {interrupt : true});
  }
 }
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
 
  chrome.tts.stop(); // always stop — never queue, stop button always works

  _currentText = text; // tracks what's actively playing

  _speaking = true;
  _pendingText = null;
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

export function announce(message, priority = 'polite') {
  chrome.tts.stop();
  _speaking = false;
  _paused = false;
  _currentText = message;
  _speaking = true;
  chrome.tts.speak(message, {
    rate: _rate || 1.0,
    enqueue: false,
    onEvent: (e) => {
      if (e.type === 'end' || e.type === 'interrupted' || e.type === 'cancelled') {
        _speaking = false;
        _currentText = '';
      }
    }
  });
}

export function stop() {
  chrome.tts.stop();
  _speaking = false;
  _paused = false;
  window.speechSynthesis.cancel(); // also stop any Web Speech API utterances just in case
  _pendingText = null;
  _currentText = null;
}

export function pause() {
  if (!_speaking || _paused) return;
  _pendingText = _currentText; // store current text to resume later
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
      if (chrome.runtime.lastError) { resolve(); return; }
      if (prefs.tts_rate) _rate = prefs.tts_rate;
      if (prefs.tts_pitch) _pitch = prefs.tts_pitch;
      if (prefs.tts_enabled !== undefined) _enabled = prefs.tts_enabled;
      resolve();
    });
  });
}

export async function savePrefs() {
  chrome.storage.local.set({ tts_rate: _rate, tts_pitch: _pitch, tts_enabled: _enabled }, () => {
    if (chrome.runtime.lastError) { /* storage full or unavailable — ignore */ }
  });
}