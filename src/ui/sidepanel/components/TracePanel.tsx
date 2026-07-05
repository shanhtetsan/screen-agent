import React from 'react';
import type { TraceStep } from '../store';

interface Props {
  steps: TraceStep[];
  currentPhase: string;
}

const STATUS_ICON: Record<TraceStep['status'], string> = {
  done: '✓',
  error: '✗',
};

const STATUS_CLS: Record<TraceStep['status'], string> = {
  done: 'text-green-400',
  error: 'text-red-400',
};

const STEP_ROW_CLS: Record<TraceStep['status'], string> = {
  done: 'text-gray-200',
  error: 'text-red-300',
};

export default function TracePanel({ steps, currentPhase }: Props): React.ReactElement | null {
  if (steps.length === 0 && !currentPhase) return null;

  return (
    <div
      className="mx-0.5 rounded-xl border border-gray-700/70 bg-gray-800/60 overflow-hidden"
      aria-label="Agent trace"
    >
      {/* Header row */}
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-gray-700/40">
        <span aria-hidden="true" className="text-gray-500 text-[10px]">◈</span>
        <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-widest">
          Agent steps
        </span>
        {steps.length > 0 && (
          <span className="ml-auto text-[10px] text-gray-500 tabular-nums">
            {steps.length} step{steps.length !== 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Step list — role="log" with aria-live so each new step is announced */}
      <ol
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Completed agent steps"
        className="flex flex-col divide-y divide-gray-700/30 list-none p-0 m-0"
      >
        {steps.map((s) => (
          <li
            key={s.id}
            className={`flex items-center gap-2.5 px-3 py-2 ${STEP_ROW_CLS[s.status]}`}
          >
            <span
              aria-hidden="true"
              className={`flex-none text-xs font-bold w-3 text-center ${STATUS_CLS[s.status]}`}
            >
              {STATUS_ICON[s.status]}
            </span>
            <span className="text-sm flex-1 leading-tight">
              {s.label}
            </span>
          </li>
        ))}
      </ol>

      {/* Current-phase indicator — shown while the loop is actively running */}
      {currentPhase && (
        <div
          className="flex items-center gap-2.5 px-3 py-2 border-t border-gray-700/40"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-label={currentPhase}
        >
          {/* Animated activity dots */}
          <span aria-hidden="true" className="flex gap-0.5 flex-none">
            <span className="w-1 h-1 rounded-full bg-amber-400 animate-bounce [animation-delay:0ms]" />
            <span className="w-1 h-1 rounded-full bg-amber-400 animate-bounce [animation-delay:100ms]" />
            <span className="w-1 h-1 rounded-full bg-amber-400 animate-bounce [animation-delay:200ms]" />
          </span>
          <span className="text-sm text-amber-300 italic">{currentPhase}</span>
        </div>
      )}
    </div>
  );
}
