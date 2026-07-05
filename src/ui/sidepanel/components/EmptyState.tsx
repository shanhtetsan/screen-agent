import React, { useEffect, useState } from 'react';
import Logo from './Logo';
import { IconBolt } from './MenuIcons';
import { getDomain, getQuickActions, touchQuickAction, type QuickAction } from '../quickActions';
import { useLoop } from '../hooks/useLoop';

export default function EmptyState(): React.ReactElement {
  const [quickActions, setQuickActions] = useState<QuickAction[]>([]);
  const { submit } = useLoop();

  // Suggest saved quick actions for the current site, if any exist.
  useEffect(() => {
    let cancelled = false;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs[0]?.url;
      if (!url) return;
      let domain: string;
      try {
        domain = getDomain(url);
      } catch {
        return; // not a parseable http(s) URL (e.g. chrome:// pages)
      }
      void getQuickActions(domain).then((actions) => {
        if (!cancelled) setQuickActions(actions);
      });
    });
    return () => { cancelled = true; };
  }, []);

  function handleQuickAction(action: QuickAction) {
    void touchQuickAction(action.id);
    void submit(action.phrase);
  }

  return (
    <section
      aria-label="Getting started with Screen Agent"
      className="flex flex-col items-center gap-7 px-4 pt-8 pb-6 w-full"
    >
      {/* Center logo + tagline */}
      <div className="flex flex-col items-center gap-3 text-center">
        {/* Accessibility figure logo — aria-hidden; the h1 in Header carries the app name */}
        <Logo size={52} />

        <p className="text-gray-300 text-base leading-snug max-w-[220px]">
          Control and read any page by voice or text
        </p>
      </div>

      {/* Quick action chips — REAL interactive buttons, unlike the category hints
          below. This is a deliberate, reasoned exception to the non-interactive
          hint pattern: these are saved shortcuts the user explicitly opted to
          create (see useLoop's save-prompt flow), so tapping one is expected
          and desired — not a stray-tap risk like the passive category list is. */}
      {quickActions.length > 0 && (
        <div className="w-full flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wide px-1">
            Quick actions for this site
          </h2>
          <ul
            className="w-full flex flex-col gap-2 list-none p-0 m-0"
            aria-label="Saved quick actions for this site"
          >
            {quickActions.map((action) => (
              <li key={action.id}>
                <button
                  type="button"
                  onClick={() => handleQuickAction(action)}
                  aria-label={`Quick action: ${action.phrase}`}
                  className={[
                    'flex items-center gap-3 w-full px-3 py-2.5 rounded-lg text-left',
                    'bg-green-900/30 border border-green-700/50 hover:bg-green-900/50',
                    'transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
                  ].join(' ')}
                >
                  <span aria-hidden="true" className="flex-none text-green-400 w-5 flex items-center justify-center">
                    <IconBolt />
                  </span>
                  <span className="text-base font-medium text-gray-100 truncate">{action.phrase}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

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
