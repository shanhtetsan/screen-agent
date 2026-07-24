import React, { useState, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { useLoop } from '../hooks/useLoop';
import { useVoice } from '../hooks/useVoice';
import { useMicPermission } from '../hooks/useMicPermission';
import { writePolite } from '../hooks/useAnnounce';
import * as tts from '../tts';
import { hasWakePhrase } from '../voiceCommands';

// ── Mic SVG icons (Tabler outline style, 24×24 viewBox) ───────────────────────

// ti-microphone — standard mic glyph used for idle and listening states.
function MicIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="9" y="2" width="6" height="11" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
    </svg>
  );
}

// ti-microphone-off — mic with diagonal slash used for permission-denied state.
function MicOffIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {/* Mic body, pickup arc, stand, base — then slash on top */}
      <rect x="9" y="2" width="6" height="11" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
      {/* Diagonal slash — rendered last so it visually crosses the mic */}
      <line x1="3" y1="3" x2="21" y2="21" />
    </svg>
  );
}

// ── Input component ────────────────────────────────────────────────────────────

export default function Input(): React.ReactElement {
  const [text, setText] = useState('');
  const loopStatus = useStore((s) => s.loopStatus);
  const modelStatus = useStore((s) => s.modelStatus);
  const { submit } = useLoop();
  const { isListening, toggleListening, transcript, error } = useVoice();
  const micPerm = useMicPermission();
  const submittedTranscript = useRef('');
  const textRef = useRef<HTMLInputElement>(null);

  const isBusy = loopStatus === 'observing' || loopStatus === 'thinking' || loopStatus === 'acting';
  // Model still loading/erroring is a hard gate — nothing can run yet, wake
  // phrase or not. isBusy (a task actively running) is deliberately NOT a
  // hard gate: the text field and mic must stay usable during isBusy
  // specifically so a wake-phrase interrupt like "Screen Agent stop" can
  // reach submit() at all — requestLoopCancel/tryVoiceCommand are otherwise
  // unreachable if every input surface locks down while busy. Only an
  // ordinary (non-wake-phrase) utterance stays blocked during isBusy, via
  // hasWakePhrase checks below, so a second unrelated task can't queue up
  // mid-run.
  const isModelBlocking = modelStatus !== 'ready';

  // Mic permission state: 'denied' shows mic-off icon and blocks the button.
  const micDenied = micPerm === 'denied';

  // Submit voice transcript when it arrives; guard against re-firing same transcript.
  useEffect(() => {
    if (!transcript || transcript === submittedTranscript.current) return;
    if (isModelBlocking) return; // nothing can run yet regardless of phrasing
    if (isBusy && !hasWakePhrase(transcript, 'voice')) {
      // Busy and not a self-control command — mark it consumed and drop it
      // now, rather than merely skipping it, so it can't get silently
      // auto-submitted later once isBusy flips back to false (this effect
      // re-runs on every isBusy change; an un-consumed transcript would
      // otherwise fire late as an unrequested second task).
      submittedTranscript.current = transcript;
      return;
    }
    submittedTranscript.current = transcript;
    void submit(transcript, 'voice');
  }, [transcript, isBusy, isModelBlocking, submit]);

  // Announce voice recognition state changes so BLV users know when the mic is live.
  const srMode = useStore((s) => s.srMode);
  const setListening = useStore((s) => s.setListening);
  const prevListeningRef = useRef(false);
  useEffect(() => {
    if (isListening && !prevListeningRef.current) {
      writePolite('Listening.');
      if (!srMode) tts.speak('Listening.');
    } else if (!isListening && prevListeningRef.current && !error) {
      writePolite('Stopped listening.');
      if (!srMode) tts.speak('Stopped listening.');
    }
    prevListeningRef.current = isListening;
  }, [isListening, error, srMode]);

  // Mirror local listening state into the store so Header's transient mic icon
  // (Part 2 of the declutter redesign) can reflect it without owning its own
  // SpeechRecognition instance.
  useEffect(() => {
    setListening(isListening);
  }, [isListening, setListening]);

  // Barge-in: pressing the mic while Screen Agent is speaking should interrupt
  // the speech immediately, then start listening — one press, not two.
  function handleMicClick() {
    if (!isListening && (tts.isSpeaking() || tts.isPaused())) {
      tts.stop();
    }
    toggleListening();
  }

  function handleSend() {
    const trimmed = text.trim();
    if (!trimmed || isModelBlocking) return;
    // Busy and not a self-control command — block it here so a second task
    // can't queue up mid-run; a wake-phrase command still flows through to
    // submit(), which routes it via tryVoiceCommand before its own busy-guard.
    if (isBusy && !hasWakePhrase(trimmed, 'text')) return;
    void submit(trimmed, 'text');
    setText('');
    textRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') handleSend();
  }

  // ── Mic button derivations ─────────────────────────────────────────────────

  // The mic button is disabled when:
  //   • model is still loading/erroring (isModelBlocking)
  //   • mic permission is explicitly denied (micDenied)
  // isBusy does NOT disable the mic — starting a capture while busy is how a
  // spoken "Screen Agent stop" reaches submit() at all; the transcript effect
  // above is what actually filters out non-wake-phrase speech while busy.
  // While actively listening we do NOT disable — the click should stop listening.
  const micBtnDisabled = !isListening && (isModelBlocking || micDenied);

  // Text field / Send button: busy blocks only non-wake-phrase text, computed
  // per-keystroke against the field's current content (never the HTML
  // `disabled` attribute on the text input itself — that would also block
  // typing the wake phrase in the first place).
  const trimmedText = text.trim();
  const textBlockedByBusy = isBusy && !hasWakePhrase(trimmedText, 'text');
  const sendDisabled = isModelBlocking || !trimmedText || textBlockedByBusy;

  // Aria label changes with state so a screen reader announces it correctly.
  const micLabel = isListening
    ? 'Stop voice input'
    : micDenied
      ? 'Microphone access needed'
      : 'Start voice input';

  // Visual state classes for the circular button.
  const micBtnCls = [
    'flex-none w-10 h-10 rounded-full flex items-center justify-center',
    'transition-colors focus:outline-none focus:ring-2 focus:ring-green-400',
    isListening
      ? 'bg-green-500 text-white animate-pulse'
      : micDenied
        ? 'bg-gray-700 text-gray-500 opacity-60 cursor-not-allowed'
        : isModelBlocking
          ? 'bg-gray-700 text-gray-500 cursor-not-allowed opacity-50'
          : 'bg-gray-700 text-gray-300 hover:bg-gray-600 active:bg-gray-500',
  ].join(' ');

  return (
    <div className="flex flex-col gap-1 px-3 py-3 border-t border-gray-700 bg-gray-900">
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        {/* Mic button — three visual states: idle / listening / no-permission */}
        <button
          id="btn-voice"
          type="button"
          onClick={handleMicClick}
          disabled={micBtnDisabled}
          aria-disabled={micBtnDisabled}
          aria-label={micLabel}
          aria-pressed={isListening}
          className={micBtnCls}
        >
          {micDenied ? <MicOffIcon /> : <MicIcon />}
        </button>

        {/* Text input */}
        <input
          id="chat-input"
          ref={textRef}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isModelBlocking}
          placeholder={
            isModelBlocking
              ? 'Loading model…'
              : isBusy
                ? 'Say "Screen Agent stop" to interrupt…'
                : 'Type a command…'
          }
          aria-label="Type your command"
          aria-disabled={isModelBlocking}
          className={[
            'flex-1 rounded-xl px-3 py-2 text-base bg-gray-800 text-white',
            'border border-gray-600 focus:outline-none focus:ring-2 focus:ring-green-400',
            isModelBlocking ? 'opacity-50 cursor-not-allowed' : '',
          ].join(' ')}
        />

        {/* Send button */}
        <button
          type="button"
          onClick={handleSend}
          disabled={sendDisabled}
          aria-disabled={sendDisabled}
          aria-label="Send command"
          className={[
            'flex-none w-10 h-10 rounded-full flex items-center justify-center text-lg',
            'transition-colors focus:outline-none focus:ring-2 focus:ring-green-400',
            sendDisabled
              ? 'bg-gray-700 text-gray-500 cursor-not-allowed'
              : 'bg-green-600 text-white hover:bg-green-500 active:bg-green-700',
          ].join(' ')}
        >
          <span aria-hidden="true">&#10148;</span>
        </button>
      </div>
    </div>
  );
}
