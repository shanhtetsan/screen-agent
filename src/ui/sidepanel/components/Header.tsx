import React from 'react';
import { useStore } from '../store';
import Logo from './Logo';

interface Props {
  title?: string;
  onBack?: () => void;
}

// ti-microphone, small — transient glance indicator shown only while voice
// input is active. aria-hidden: the "Listening." state is already announced
// via writePolite/tts elsewhere, this is purely a visual anchor for sighted
// and low-vision users glancing at the header.
function MicGlanceIcon(): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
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

export default function Header({ title = 'Screen Agent', onBack }: Props): React.ReactElement {
  const modelStatus = useStore((s) => s.modelStatus);
  const loopStatus = useStore((s) => s.loopStatus);
  const modelProgress = useStore((s) => s.modelProgress);
  const modelLoadShowPercent = useStore((s) => s.modelLoadShowPercent);
  const isListening = useStore((s) => s.isListening);

  const isBusy = loopStatus === 'observing' || loopStatus === 'thinking' || loopStatus === 'acting';
  const isLoading = modelStatus === 'loading';
  const pct = Math.round(modelProgress * 100);

  // Header is the single visual status anchor (main-screen declutter) — the
  // separate bottom status bar and per-screen loading indicators are gone.
  // All of these states are already announced via writePolite/tts elsewhere;
  // this is visual-only consolidation, not a new announcement channel.
  const statusLabel =
    modelStatus === 'error' ? 'Error' :
    isLoading ? (modelLoadShowPercent ? `Loading ${pct}%` : 'Loading…') :
    isBusy ? 'Working' : 'Ready';

  const dotCls =
    modelStatus === 'error' ? 'bg-red-400' :
    isBusy || isLoading ? 'bg-amber-400 animate-pulse' :
    'bg-green-400';

  const labelCls =
    modelStatus === 'error' ? 'text-red-400' :
    isBusy || isLoading ? 'text-amber-400' :
    'text-green-400';

  return (
    <header
      className="flex items-center gap-2.5 px-3 py-2.5 border-b border-gray-700/60 bg-gray-900 flex-none select-none"
      role="banner"
    >
      {onBack ? (
        <button
          id="btn-back"
          type="button"
          onClick={onBack}
          aria-label="Back to chat"
          className={[
            'flex-none w-7 h-7 flex items-center justify-center rounded text-lg leading-none',
            'text-gray-300 bg-gray-800 hover:bg-gray-700 hover:text-white transition-colors',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
          ].join(' ')}
        >
          <span aria-hidden="true">&#8592;</span>
        </button>
      ) : (
        // App icon — accessibility figure logo; aria-hidden, the h1 carries the name
        <Logo size={22} className="flex-none" />
      )}

      {/* App / screen name */}
      <h1 className="text-base font-semibold text-white tracking-tight flex-1">
        {title}
      </h1>

      {/* Live status badge — screen readers hear state changes via aria-live */}
      <div
        className="flex items-center gap-1.5 flex-none"
        aria-live="polite"
        aria-atomic="true"
        aria-label={`Status: ${statusLabel}`}
      >
        <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full flex-none ${dotCls}`} />
        <span className={`text-xs font-medium tabular-nums ${labelCls}`} aria-hidden="true">
          {statusLabel}
        </span>
        {isListening && (
          <span aria-hidden="true" className="text-green-400 flex-none">
            <MicGlanceIcon />
          </span>
        )}
      </div>
    </header>
  );
}
