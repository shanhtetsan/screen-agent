import React from 'react';
import { CAPABILITIES } from './capabilityData';

// Descriptive-only grid, same non-interactive pattern as EmptyState's category list —
// a stray tap here must never trigger an action, so these are plain list items, not buttons.
export default function CapabilityGrid(): React.ReactElement {
  return (
    <ul
      className="w-full grid grid-cols-2 gap-2 list-none p-0 m-0"
      aria-label="What Screen Agent can help with"
    >
      {CAPABILITIES.map(({ id, icon, name, description }) => (
        <li
          key={id}
          className="flex flex-col gap-1 px-3 py-3 rounded-lg bg-gray-800/50 border border-gray-700/50"
          aria-label={`${name}. ${description}`}
        >
          <span aria-hidden="true" className="text-xl leading-none">{icon}</span>
          <span className="text-sm font-medium text-gray-100">{name}</span>
          <span className="text-xs text-gray-400 leading-tight">{description}</span>
        </li>
      ))}
    </ul>
  );
}
