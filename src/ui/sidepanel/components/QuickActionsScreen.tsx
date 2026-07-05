import React, { useEffect, useState } from 'react';
import { listAllQuickActions, deleteQuickAction, type QuickAction } from '../quickActions';
import { IconTrash } from './MenuIcons';

function groupByDomain(actions: QuickAction[]): Array<[string, QuickAction[]]> {
  const groups = new Map<string, QuickAction[]>();
  for (const action of actions) {
    const list = groups.get(action.domain) ?? [];
    list.push(action);
    groups.set(action.domain, list);
  }
  return Array.from(groups.entries());
}

export default function QuickActionsScreen(): React.ReactElement {
  const [actions, setActions] = useState<QuickAction[] | null>(null);

  function refresh() {
    void listAllQuickActions().then(setActions);
  }

  useEffect(refresh, []);

  async function handleDelete(id: string) {
    await deleteQuickAction(id);
    refresh();
  }

  if (actions === null) {
    return (
      <section aria-label="Quick actions" className="px-3 py-3">
        <p className="text-sm text-gray-400">Loading…</p>
      </section>
    );
  }

  const groups = groupByDomain(actions);

  return (
    <section
      aria-label="Quick actions"
      className="flex flex-col gap-4 px-3 py-3 overflow-y-auto flex-1 min-h-0"
    >
      {groups.length === 0 ? (
        <p className="text-sm text-gray-400">
          No quick actions saved yet — after you complete a task, Screen Agent will offer to
          save it here.
        </p>
      ) : (
        groups.map(([domain, domainActions]) => (
          <div key={domain} className="flex flex-col gap-1.5">
            <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wide">{domain}</h2>
            <ul className="flex flex-col gap-1.5 list-none p-0 m-0">
              {domainActions.map((action) => (
                <li
                  key={action.id}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700/50"
                >
                  <span className="flex-1 text-base text-gray-100 truncate">{action.phrase}</span>
                  <button
                    type="button"
                    onClick={() => handleDelete(action.id)}
                    aria-label={`Delete quick action: ${action.phrase}`}
                    className={[
                      'flex-none w-8 h-8 flex items-center justify-center rounded text-red-300',
                      'bg-red-950/30 hover:bg-red-950/60 transition-colors',
                      'focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
                    ].join(' ')}
                  >
                    <span aria-hidden="true"><IconTrash /></span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
