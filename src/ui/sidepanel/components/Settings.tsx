import React, { useEffect, useState } from 'react';
import { useStore } from '../store';
import {
  isLoggingEnabled,
  setLoggingEnabled,
  markTaskBoundary,
  exportSessionLog,
  clearSessionLog,
} from '../researchLog';
import { resetForNewParticipant } from '../researcherReset';

interface Props {
  onReplayOnboarding: () => void;
}

const srLabel = (srMode: boolean) => `Screen reader mode: ${srMode ? 'on' : 'off'}`;

// Standard browser download pattern — no chrome.downloads permission is
// declared in manifest.json, and a Blob + temporary anchor doesn't need one.
function downloadJson(filename: string, json: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Settings({ onReplayOnboarding }: Props): React.ReactElement {
  const srMode = useStore((s) => s.srMode);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const ttsRate = useStore((s) => s.ttsRate);
  const setTTSRate = useStore((s) => s.setTTSRate);

  // ── Researcher tools state (Part 1 + Part 2 — opt-in, study-only) ─────────
  const [loggingEnabled, setLoggingEnabledState] = useState(false);
  const [boundaryLabel, setBoundaryLabel] = useState('');
  const [alsoResetOnboarding, setAlsoResetOnboarding] = useState(false);

  useEffect(() => {
    isLoggingEnabled().then(setLoggingEnabledState);
  }, []);

  async function handleToggleLogging() {
    const next = !loggingEnabled;
    await setLoggingEnabled(next);
    setLoggingEnabledState(next);
  }

  async function handleMarkBoundary() {
    const label = boundaryLabel.trim();
    if (!label) return;
    await markTaskBoundary(label);
    setBoundaryLabel('');
  }

  async function handleExportLog() {
    const json = await exportSessionLog();
    downloadJson(`screen-agent-session-log-${Date.now()}.json`, json);
  }

  async function handleClearLog() {
    if (!window.confirm('Clear the session log? This cannot be undone.')) return;
    await clearSessionLog();
  }

  async function handleReset() {
    if (
      !window.confirm(
        'Reset for a new participant? This clears quick actions, chat history, and the session log' +
          (alsoResetOnboarding ? ', and replays onboarding.' : '.'),
      )
    ) {
      return;
    }
    await resetForNewParticipant({ alsoResetOnboarding });
  }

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

      <div aria-hidden="true" className="h-px bg-gray-800 mt-2" />

      {/* Researcher tools — visually/semantically separated from normal
          settings above. Study-only: opt-in logging and participant reset. */}
      <section
        aria-label="Researcher tools"
        className="flex flex-col gap-4 pt-1 border-t border-dashed border-gray-700"
      >
        <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
          Researcher tools
        </h2>

        {/* Session logging toggle */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-medium text-gray-300">Enable session logging</span>
            <span className="text-xs text-gray-500">
              Local-only. Never records speech or task text — only tool/outcome metadata.
            </span>
          </div>
          <button
            type="button"
            onClick={handleToggleLogging}
            aria-pressed={loggingEnabled}
            aria-label={`Session logging: ${loggingEnabled ? 'on' : 'off'}`}
            className={[
              'flex-none px-3 py-1.5 rounded-lg text-sm font-medium transition-colors',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
              loggingEnabled
                ? 'bg-violet-700 text-white hover:bg-violet-600'
                : 'bg-gray-700 text-gray-200 hover:bg-gray-600',
            ].join(' ')}
          >
            {loggingEnabled ? 'On' : 'Off'}
          </button>
        </div>

        {/* Mark task boundary */}
        <div className="flex flex-col gap-2">
          <label htmlFor="researcher-boundary-label" className="text-sm font-medium text-gray-300">
            Mark task boundary
          </label>
          <div className="flex items-center gap-2">
            <input
              id="researcher-boundary-label"
              type="text"
              value={boundaryLabel}
              onChange={(e) => setBoundaryLabel(e.target.value)}
              placeholder="e.g. Task 3: guided form"
              aria-label="Task boundary label"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-sm text-gray-100 placeholder:text-gray-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
            />
            <button
              type="button"
              onClick={() => void handleMarkBoundary()}
              aria-label="Mark task boundary in the session log"
              className="flex-none px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
            >
              Mark
            </button>
          </div>
        </div>

        {/* Export / clear log */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleExportLog()}
            aria-label="Export session log as JSON"
            className="flex-1 px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-800/50 hover:bg-gray-800 border border-gray-700/50 text-gray-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
          >
            Export session log
          </button>
          <button
            type="button"
            onClick={() => void handleClearLog()}
            aria-label="Clear session log"
            className="flex-1 px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-800/50 hover:bg-gray-800 border border-gray-700/50 text-gray-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
          >
            Clear session log
          </button>
        </div>

        <div aria-hidden="true" className="h-px bg-gray-800" />

        {/* Reset for new participant */}
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm text-gray-400">
            <input
              type="checkbox"
              checked={alsoResetOnboarding}
              onChange={(e) => setAlsoResetOnboarding(e.target.checked)}
              aria-label="Also reset onboarding"
              className="accent-[#185FA5]"
            />
            Also reset onboarding
          </label>
          <button
            type="button"
            onClick={() => void handleReset()}
            aria-label="Reset for new participant. Clears quick actions, chat history, and the session log."
            className="w-full px-3 py-2.5 rounded-lg text-base font-medium bg-red-900/40 hover:bg-red-900/60 border border-red-800/60 text-red-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
          >
            Reset for new participant
          </button>
        </div>
      </section>
    </section>
  );
}
