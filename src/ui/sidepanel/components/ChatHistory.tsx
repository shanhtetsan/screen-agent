import React, { useEffect, useState } from 'react';
import { listAllTabHistories, clearAllTabHistory, type TabHistoryEntry } from '../hooks/useTabHistory';
import { IconTrash } from './MenuIcons';

function timeAgo(ms: number): string {
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return `${day}d ago`;
}

export default function ChatHistory(): React.ReactElement {
  const [entries, setEntries] = useState<TabHistoryEntry[] | null>(null);

  function refresh() {
    void listAllTabHistories().then(setEntries);
  }

  useEffect(refresh, []);

  async function handleClearAll() {
    await clearAllTabHistory();
    refresh();
  }

  if (entries === null) {
    return (
      <section aria-label="Chat history" className="px-3 py-3">
        <p className="text-sm text-gray-400">Loading…</p>
      </section>
    );
  }

  return (
    <section
      aria-label="Chat history"
      className="flex flex-col gap-3 px-3 py-3 overflow-y-auto flex-1 min-h-0"
    >
      {entries.length === 0 ? (
        <p className="text-sm text-gray-400">
          No conversations yet this browser session. Once you talk to Screen Agent on a
          page, it'll show up here.
        </p>
      ) : (
        <>
          <ul className="flex flex-col gap-2 list-none p-0 m-0" aria-label="Past conversations">
            {entries.map((entry) => {
              const last = entry.messages[entry.messages.length - 1];
              return (
                <li
                  key={entry.tabId}
                  className="flex flex-col gap-1 px-3 py-2.5 rounded-lg bg-gray-800/50 border border-gray-700/50"
                  aria-label={`${entry.domain}, ${entry.messages.length} messages, last active ${timeAgo(entry.lastUpdated)}`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-base font-medium text-gray-100 truncate">{entry.domain}</span>
                    <span className="text-sm text-gray-500 flex-none">{timeAgo(entry.lastUpdated)}</span>
                  </div>
                  <p className="text-sm text-gray-400 truncate">
                    {entry.messages.length} message{entry.messages.length !== 1 ? 's' : ''}
                    {last ? ` · ${last.text}` : ''}
                  </p>
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={handleClearAll}
            aria-label="Clear all chat history"
            className={[
              'flex items-center justify-center gap-2 w-full px-3 py-2 rounded-lg text-sm font-medium',
              'text-red-300 bg-red-950/40 border border-red-900/50 hover:bg-red-950/70',
              'transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
            ].join(' ')}
          >
            <span aria-hidden="true"><IconTrash /></span>
            Clear all history
          </button>
        </>
      )}
    </section>
  );
}
