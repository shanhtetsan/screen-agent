import React from 'react';
import { useStore } from '../store';
import Logo from './Logo';

export default function Header(): React.ReactElement {
  const modelStatus = useStore((s) => s.modelStatus);
  const loopStatus = useStore((s) => s.loopStatus);

  const isBusy = loopStatus === 'observing' || loopStatus === 'thinking' || loopStatus === 'acting';

  const statusLabel =
    modelStatus === 'error' ? 'Error' :
    modelStatus === 'loading' ? 'Loading…' :
    isBusy ? 'Working' : 'Ready';

  const dotCls =
    modelStatus === 'error' ? 'bg-red-400' :
    isBusy ? 'bg-amber-400 animate-pulse' :
    modelStatus === 'loading' ? 'bg-gray-400 animate-pulse' :
    'bg-green-400';

  const labelCls =
    modelStatus === 'error' ? 'text-red-400' :
    isBusy ? 'text-amber-400' :
    modelStatus === 'loading' ? 'text-gray-400' :
    'text-green-400';

  return (
    <header
      className="flex items-center gap-2.5 px-3 py-2.5 border-b border-gray-700/60 bg-gray-900 flex-none select-none"
      role="banner"
    >
      {/* App icon — accessibility figure logo; aria-hidden, "Screen Agent" h1 carries the name */}
      <Logo size={22} className="flex-none" />

      {/* App name */}
      <h1 className="text-sm font-semibold text-white tracking-tight flex-1">
        Screen Agent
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
      </div>
    </header>
  );
}
