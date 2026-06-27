import React, { useState, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { useLoop } from '../hooks/useLoop';
import { useVoice } from '../hooks/useVoice';

export default function Input(): React.ReactElement {
  const [text, setText] = useState('');
  const loopStatus = useStore((s) => s.loopStatus);
  const modelStatus = useStore((s) => s.modelStatus);
  const { submit } = useLoop();
  const { isListening, startListening, transcript, error } = useVoice();
  const submittedTranscript = useRef('');
  const textRef = useRef<HTMLInputElement>(null);

  const isBusy = loopStatus === 'observing' || loopStatus === 'thinking' || loopStatus === 'acting';
  const isDisabled = modelStatus !== 'ready' || isBusy;

  // Submit voice transcript when it arrives; guard against re-firing same transcript
  useEffect(() => {
    if (transcript && transcript !== submittedTranscript.current && !isDisabled) {
      submittedTranscript.current = transcript;
      void submit(transcript);
    }
  }, [transcript, isDisabled, submit]);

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

  const micLabel = isListening
    ? 'Listening… click to stop'
    : isDisabled
      ? 'Voice input unavailable'
      : 'Start voice input';

  return (
    <div className="flex flex-col gap-1 px-3 py-3 border-t border-gray-700 bg-gray-900">
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        {/* Mic button */}
        <button
          id="btn-voice"
          type="button"
          onClick={startListening}
          disabled={isDisabled}
          aria-label={micLabel}
          aria-pressed={isListening}
          className={[
            'flex-none w-10 h-10 rounded-full flex items-center justify-center text-lg',
            'transition-colors focus:outline-none focus:ring-2 focus:ring-green-400',
            isListening
              ? 'bg-green-500 text-white animate-pulse'
              : isDisabled
                ? 'bg-gray-700 text-gray-500 cursor-not-allowed'
                : 'bg-gray-700 text-gray-300 hover:bg-gray-600',
          ].join(' ')}
        >
          {/* Unicode microphone — no emoji, more readable on screen readers via aria-label */}
          <span aria-hidden="true">&#127908;</span>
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
              : 'bg-green-600 text-white hover:bg-green-500',
          ].join(' ')}
        >
          <span aria-hidden="true">&#10148;</span>
        </button>
      </div>
    </div>
  );
}
