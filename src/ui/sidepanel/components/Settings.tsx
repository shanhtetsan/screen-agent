import React from 'react';
import { useStore } from '../store';

interface Props {
  onReplayOnboarding: () => void;
}

const srLabel = (srMode: boolean) => `Screen reader mode: ${srMode ? 'on' : 'off'}`;

export default function Settings({ onReplayOnboarding }: Props): React.ReactElement {
  const srMode = useStore((s) => s.srMode);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const ttsRate = useStore((s) => s.ttsRate);
  const setTTSRate = useStore((s) => s.setTTSRate);

  return (
    <section
      aria-label="Settings"
      className="flex flex-col gap-5 px-3 py-3 overflow-y-auto flex-1 min-h-0"
    >
      {/* Speech speed */}
      <div className="flex flex-col gap-2">
        <label htmlFor="settings-speed" className="text-base font-medium text-gray-100">
          Voice speed
        </label>
        <div className="flex items-center gap-3">
          <input
            id="settings-speed"
            type="range"
            min="0.5"
            max="2.5"
            step="0.1"
            value={ttsRate}
            onChange={(e) => setTTSRate(parseFloat(e.target.value))}
            disabled={srMode}
            aria-label={`Speech speed: ${ttsRate.toFixed(1)} times normal`}
            aria-valuemin={0.5}
            aria-valuemax={2.5}
            aria-valuenow={ttsRate}
            aria-valuetext={`${ttsRate.toFixed(1)} times normal`}
            className="flex-1 accent-[#185FA5] disabled:opacity-40 min-w-0"
          />
          <span className="text-sm text-gray-300 w-9 text-right tabular-nums flex-none" aria-hidden="true">
            {ttsRate.toFixed(1)}×
          </span>
        </div>
        {srMode && (
          <p className="text-sm text-gray-500">
            Disabled while screen reader companion mode is on — your screen reader controls speech.
          </p>
        )}
      </div>

      <div aria-hidden="true" className="h-px bg-gray-800" />

      {/* SR mode toggle */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col min-w-0">
          <span className="text-base font-medium text-gray-100">Screen reader companion mode</span>
          <span className="text-sm text-gray-400">Swaps spoken responses for screen-reader-friendly announcements</span>
        </div>
        <button
          type="button"
          onClick={toggleSRMode}
          aria-pressed={srMode}
          aria-label={srLabel(srMode)}
          className={[
            'flex-none px-3 py-1.5 rounded-lg text-sm font-medium transition-colors',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
            srMode
              ? 'bg-violet-700 text-white hover:bg-violet-600'
              : 'bg-gray-700 text-gray-200 hover:bg-gray-600',
          ].join(' ')}
        >
          {srMode ? 'On' : 'Off'}
        </button>
      </div>

      <div aria-hidden="true" className="h-px bg-gray-800" />

      {/* Replay onboarding */}
      <button
        type="button"
        onClick={onReplayOnboarding}
        aria-label="Replay onboarding. Re-shows the welcome and capability walkthrough."
        className={[
          'w-full px-3 py-2.5 rounded-lg text-base font-medium text-left',
          'bg-gray-800/50 hover:bg-gray-800 border border-gray-700/50 text-gray-100',
          'transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
        ].join(' ')}
      >
        Replay onboarding
      </button>
    </section>
  );
}
