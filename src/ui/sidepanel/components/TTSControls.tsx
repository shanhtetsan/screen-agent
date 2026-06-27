import React, { useState, useEffect } from 'react';
import { useStore } from '../store';
import * as tts from '../tts';

export default function TTSControls(): React.ReactElement {
  const srMode = useStore((s) => s.srMode);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const setTTSRate = useStore((s) => s.setTTSRate);
  const ttsRate = useStore((s) => s.ttsRate);

  const [paused, setPaused] = useState(false);

  // Keep paused indicator in sync with the TTS module state
  useEffect(() => {
    const interval = setInterval(() => {
      setPaused(tts.isPaused());
    }, 200);
    return () => clearInterval(interval);
  }, []);

  function handleStopClick() {
    tts.stop();
    setPaused(false);
  }

  function handlePauseResumeClick() {
    if (paused) {
      tts.resume();
      setPaused(false);
    } else {
      tts.pause();
      setPaused(true);
    }
  }

  function handleRateChange(e: React.ChangeEvent<HTMLInputElement>) {
    const r = parseFloat(e.target.value);
    setTTSRate(r);
  }

  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 border-t border-gray-700 bg-gray-900 text-xs"
      aria-label="Text-to-speech controls"
    >
      {/* Stop */}
      <button
        type="button"
        onClick={handleStopClick}
        disabled={srMode}
        aria-label="Stop speaking"
        title="Stop"
        className="w-7 h-7 rounded flex items-center justify-center bg-gray-700 text-gray-300 hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <span aria-hidden="true">&#9632;</span>
      </button>

      {/* Pause / Resume */}
      <button
        type="button"
        onClick={handlePauseResumeClick}
        disabled={srMode}
        aria-label={paused ? 'Resume speaking' : 'Pause speaking'}
        aria-pressed={paused}
        title={paused ? 'Resume' : 'Pause'}
        className="w-7 h-7 rounded flex items-center justify-center bg-gray-700 text-gray-300 hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <span aria-hidden="true">{paused ? '&#9654;' : '&#9646;&#9646;'}</span>
      </button>

      {/* Rate slider */}
      <label className="flex items-center gap-1.5 flex-1">
        <span className="text-gray-400 whitespace-nowrap" aria-hidden="true">Speed</span>
        <input
          type="range"
          min="0.5"
          max="2.5"
          step="0.1"
          value={ttsRate}
          onChange={handleRateChange}
          disabled={srMode}
          aria-label={`Speech rate: ${ttsRate.toFixed(1)} times`}
          aria-valuemin={0.5}
          aria-valuemax={2.5}
          aria-valuenow={ttsRate}
          aria-valuetext={`${ttsRate.toFixed(1)} times`}
          className="flex-1 accent-violet-500 disabled:opacity-40"
        />
        <span
          className="text-gray-300 w-8 text-right tabular-nums"
          aria-hidden="true"
        >
          {ttsRate.toFixed(1)}×
        </span>
      </label>

      {/* SR mode toggle */}
      <button
        type="button"
        onClick={toggleSRMode}
        aria-pressed={srMode}
        aria-label={srMode ? 'Disable screen reader mode' : 'Enable screen reader mode'}
        title="SR mode"
        className={[
          'px-2 py-1 rounded text-xs font-mono border transition-colors',
          srMode
            ? 'bg-violet-600 text-white border-violet-500'
            : 'bg-gray-800 text-gray-400 border-gray-600 hover:bg-gray-700',
        ].join(' ')}
      >
        SR
      </button>
    </div>
  );
}
