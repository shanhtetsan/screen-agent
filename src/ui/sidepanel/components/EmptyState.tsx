import React from 'react';
import Logo from './Logo';
import { IconBook, IconCompass, IconClick } from './HintIcons';

// Category hints — plain descriptive list items, NOT interactive buttons.
// A stray tap on these must never trigger an action.
const CATEGORIES = [
  {
    Icon: IconBook,
    label: 'Read',
    detail: 'summarize or read any part aloud',
  },
  {
    Icon: IconCompass,
    label: 'Navigate',
    detail: 'jump to any section or page',
  },
  {
    Icon: IconClick,
    label: 'Act',
    detail: 'click, search, or fill anything',
  },
] as const;

export default function EmptyState(): React.ReactElement {
  return (
    <section
      aria-label="Getting started with Screen Agent"
      className="flex flex-col items-center gap-7 px-4 pt-8 pb-6 w-full"
    >
      {/* Center logo + tagline */}
      <div className="flex flex-col items-center gap-3 text-center">
        {/* Accessibility figure logo — aria-hidden; the h1 in Header carries the app name */}
        <Logo size={52} />

        <p className="text-gray-300 text-sm leading-snug max-w-[220px]">
          Control and read any page by voice or text
        </p>
      </div>

      {/* Category hints — non-interactive, describes capabilities only */}
      <ul
        className="w-full flex flex-col gap-2 list-none p-0 m-0"
        aria-label="What Screen Agent can do"
      >
        {CATEGORIES.map(({ Icon, label, detail }) => (
          <li
            key={label}
            className="flex items-center gap-3 px-3 py-2.5 rounded-lg bg-gray-800/50 border border-gray-700/50"
          >
            <span
              className="flex-none text-green-400 w-5 flex items-center justify-center"
            >
              <Icon />
            </span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="text-sm font-medium text-gray-100">{label}</span>
              <span className="text-xs text-gray-400 leading-tight">{detail}</span>
            </div>
          </li>
        ))}
      </ul>

      {/* Keyboard shortcut hint */}
      <p
        className="text-[11px] text-gray-500 text-center leading-relaxed"
        aria-label="Keyboard shortcuts: Alt Shift Q to type, Alt Shift M to speak"
      >
        <kbd
          aria-hidden="true"
          className="px-1.5 py-0.5 mx-0.5 rounded bg-gray-800 border border-gray-600 text-gray-300 font-mono text-[10px]"
        >
          Alt+Shift+Q
        </kbd>
        {' to type · '}
        <kbd
          aria-hidden="true"
          className="px-1.5 py-0.5 mx-0.5 rounded bg-gray-800 border border-gray-600 text-gray-300 font-mono text-[10px]"
        >
          Alt+Shift+M
        </kbd>
        {' to speak'}
      </p>
    </section>
  );
}
