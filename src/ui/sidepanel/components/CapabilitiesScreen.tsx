import React from 'react';
import CapabilityGrid from './CapabilityGrid';

// Discoverability for the pre-LLM voice/text settings commands (voiceCommands.ts)
// — these execute instantly and never touch the model, so they're worth calling
// out separately from the task-oriented capabilities above. Every phrase here
// requires the "Screen Agent" wake phrase (or the "SA" shorthand when typing)
// so these commands are never confused with a real page task.
const VOICE_COMMANDS: ReadonlyArray<{ phrase: string; detail: string }> = [
  { phrase: '"Screen Agent stop"', detail: 'halt speech, and cancel a task if one is running' },
  { phrase: '"Screen Agent quiet" / "...mute"', detail: 'silence speech only — a running task keeps going' },
  { phrase: '"Screen Agent pause" / "...continue"', detail: 'pause or resume the current response' },
  { phrase: '"Screen Agent slower" / "...faster"', detail: 'adjust speaking speed' },
  { phrase: '"Screen Agent normal speed"', detail: 'reset speaking speed to 1.0×' },
  { phrase: '"Screen Agent repeat"', detail: 'hear the last response again' },
  { phrase: '"Screen Agent screen reader mode on / off"', detail: 'toggle companion mode' },
];

// Header (rendered by App.tsx) already carries the "Capabilities" title and
// back button for this screen — this component is just the scrollable body,
// reusing the same CapabilityGrid built for onboarding screen 4.
export default function CapabilitiesScreen(): React.ReactElement {
  return (
    <section
      aria-label="Capabilities"
      className="flex flex-col gap-5 px-3 py-3 overflow-y-auto flex-1 min-h-0"
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-gray-400">Here's everything Screen Agent can help with:</p>
        <CapabilityGrid />
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wide px-1">
          Voice commands
        </h2>
        <p className="text-sm text-gray-400 px-1">
          Say "Screen Agent" before a command — like "Screen Agent slower" or "Screen
          Agent stop" — to control Screen Agent itself, separate from asking it to do
          something on the page. When typing, "SA" also works as a shortcut.
        </p>
        <ul
          className="w-full flex flex-col gap-2 list-none p-0 m-0"
          aria-label="Voice and text self-control commands"
        >
          {VOICE_COMMANDS.map(({ phrase, detail }) => (
            <li
              key={phrase}
              className="flex flex-col gap-0.5 px-3 py-2.5 rounded-lg bg-gray-800/50 border border-gray-700/50"
              aria-label={`${phrase}: ${detail}`}
            >
              <span className="text-base font-medium text-gray-100">{phrase}</span>
              <span className="text-sm text-gray-400 leading-tight">{detail}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
