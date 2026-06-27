import React from 'react';
import { useStore } from '../store';
import { EXAMPLE_GROUPS, KEYBOARD_HINT } from './emptyStateData';

interface Props {
  onSubmit: (command: string) => void;
}

export default function EmptyState({ onSubmit }: Props): React.ReactElement {
  const loopStatus = useStore((s) => s.loopStatus);
  const modelStatus = useStore((s) => s.modelStatus);

  const isBusy =
    loopStatus === 'observing' || loopStatus === 'thinking' || loopStatus === 'acting';
  const isDisabled = modelStatus !== 'ready' || isBusy;

  return (
    <section
      aria-label="Getting started"
      className="flex flex-col items-center gap-6 px-4 pt-8 pb-6 w-full"
    >
      {/* Header */}
      <div className="flex flex-col items-center gap-3 text-center">
        {/* Decorative icon circle — aria-hidden, purely visual */}
        <div
          aria-hidden="true"
          className="w-11 h-11 rounded-full bg-green-900 border border-green-600 flex items-center justify-center text-green-300 text-lg select-none"
        >
          ◎
        </div>

        <h2 className="text-white font-semibold text-lg tracking-tight">Screen Agent</h2>

        <p className="text-gray-400 text-sm leading-snug max-w-xs">
          Control and read any page by voice or text. Try one of these:
        </p>
      </div>

      {/* Example groups */}
      <div className="w-full flex flex-col gap-5">
        {EXAMPLE_GROUPS.map(({ group, headingId, commands }) => (
          <div key={group} className="flex flex-col gap-1.5">
            <h3
              id={headingId}
              className="text-[10px] font-semibold text-gray-500 uppercase tracking-widest px-1"
            >
              {group}
            </h3>

            {commands.map((cmd) => (
              <button
                key={cmd}
                type="button"
                onClick={() => {
                  onSubmit(cmd);
                }}
                disabled={isDisabled}
                aria-describedby={headingId}
                className={[
                  'w-full text-left px-3 py-2.5 rounded-lg border text-sm transition-colors',
                  'focus:outline-none focus:ring-2 focus:ring-green-400 focus:ring-offset-1',
                  'focus:ring-offset-gray-900 min-h-[40px]',
                  isDisabled
                    ? 'border-gray-700 bg-gray-800/50 text-gray-500 cursor-not-allowed opacity-60'
                    : 'border-gray-700 bg-gray-800 text-gray-100 hover:bg-gray-700 hover:border-gray-500 cursor-pointer',
                ].join(' ')}
              >
                {cmd}
              </button>
            ))}
          </div>
        ))}
      </div>

      {/* Keyboard shortcut hint */}
      <p className="text-[11px] text-gray-500 text-center leading-relaxed">
        {KEYBOARD_HINT.split('Alt+Shift+Q').map((part, i, arr) =>
          i < arr.length - 1 ? (
            <React.Fragment key={i}>
              {part}
              <kbd className="px-1.5 py-0.5 mx-0.5 rounded bg-gray-800 border border-gray-600 text-gray-300 font-mono text-[10px]">
                Alt+Shift+Q
              </kbd>
            </React.Fragment>
          ) : (
            <React.Fragment key={i}>{part}</React.Fragment>
          ),
        )}
      </p>
    </section>
  );
}
