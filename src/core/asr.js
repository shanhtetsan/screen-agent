// asr.js — Speech recognition helper (Web Speech API)

let recognition = null;
let _onResult = null;
let _onEnd = null;
let _active = false;

export function isActive() { return _active; }

export function init(onResult, onEnd) {
  _onResult = onResult;
  _onEnd = onEnd;
}

export async function requestMicPermission() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(t => t.stop());
    return { granted: true };
  } catch (err) {
    return { granted: false, error: err.name };
  }
}

export async function startListening() {
  if (_active) return;

  if (!('SpeechRecognition' in window || 'webkitSpeechRecognition' in window)) {
    _onEnd && _onEnd(null, 'Speech recognition not supported in this browser.');
    return;
  }

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  recognition = new SR();
  recognition.lang = 'en-US';
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  recognition.continuous = false;

  recognition.onresult = (event) => {
    const transcript = Array.from(event.results)
      .map(r => r[0].transcript)
      .join('');
    const isFinal = event.results[event.results.length - 1].isFinal;
    _onResult && _onResult(transcript, isFinal);
  };

  recognition.onend = () => {
    _active = false;
    _onEnd && _onEnd(null, null);
  };

  recognition.onerror = (e) => {
    _active = false;
    _onEnd && _onEnd(null, e.error);
  };

  recognition.start();
  _active = true;
}

export function stopListening() {
  if (recognition && _active) {
    recognition.stop();
    _active = false;
  }
}