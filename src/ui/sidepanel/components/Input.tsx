import React, { useState, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { useLoop } from '../hooks/useLoop';
import { useVoice } from '../hooks/useVoice';
import { useMicPermission } from '../hooks/useMicPermission';
import { writePolite } from '../hooks/useAnnounce';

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
  const isDisabled = modelStatus !== 'ready' || isBusy;

  // Mic permission state: 'denied' shows mic-off icon and blocks the button.
  const micDenied = micPerm === 'denied';

  // Submit voice transcript when it arrives; guard against re-firing same transcript.
  useEffect(() => {
    if (transcript && transcript !== submittedTranscript.current && !isDisabled) {
      submittedTranscript.current = transcript;
      void submit(transcript);
    }
  }, [transcript, isDisabled, submit]);

  // Announce voice recognition state changes so BLV users know when the mic is live.
  const prevListeningRef = useRef(false);
  useEffect(() => {
    if (isListening && !prevListeningRef.current) {
      writePolite('Listening.');
    } else if (!isListening && prevListeningRef.current && !error) {
      writePolite('Stopped listening.');
    }
    prevListeningRef.current = isListening;
  }, [isListening, error]);

  function handleSend() {
    const trimmed = text.trim();
    if (!trimmed || isDisabled) return;
    void submit(trimmed);
    setText('');
    textRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') handleSend();
  }

  // ── Mic button derivations ─────────────────────────────────────────────────

  // The mic button is disabled when:
  //   • model is still loading / loop is busy (general isDisabled)
  //   • mic permission is explicitly denied (micDenied)
  // While actively listening we do NOT disable — the click should stop listening.
  const micBtnDisabled = !isListening && (isDisabled || micDenied);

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
        : isDisabled
          ? 'bg-gray-700 text-gray-500 cursor-not-allowed opacity-50'
          : 'bg-gray-700 text-gray-300 hover:bg-gray-600 active:bg-gray-500',
  ].join(' ');

  return (
    <div className="flex flex-col gap-1 px-3 py-3 border-t border-gray-700 bg-gray-900">
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        {/* Mic button — three visual states: idle / listening / no-permission */}
        <button
          id="btn-voice"
          type="button"
          onClick={toggleListening}
          disabled={micBtnDisabled}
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
          disabled={isDisabled}
          placeholder={
            modelStatus !== 'ready'
              ? 'Loading model…'
              : isBusy
                ? 'Processing…'
                : 'Type a command…'
          }
          aria-label="Type your command"
          aria-disabled={isDisabled}
          className={[
            'flex-1 rounded-xl px-3 py-2 text-sm bg-gray-800 text-white',
            'border border-gray-600 focus:outline-none focus:ring-2 focus:ring-green-400',
            isDisabled ? 'opacity-50 cursor-not-allowed' : '',
          ].join(' ')}
        />

        {/* Send button */}
        <button
          type="button"
          onClick={handleSend}
          disabled={isDisabled || !text.trim()}
          aria-label="Send command"
          className={[
            'flex-none w-10 h-10 rounded-full flex items-center justify-center text-lg',
            'transition-colors focus:outline-none focus:ring-2 focus:ring-green-400',
            isDisabled || !text.trim()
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
