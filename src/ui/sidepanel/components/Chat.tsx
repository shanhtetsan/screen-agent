import React, { useEffect, useRef } from 'react';
import { useStore } from '../store';
import { useLoop } from '../hooks/useLoop';
import EmptyState from './EmptyState';

const STATUS_LABEL: Record<string, string> = {
  observing: 'Reading page…',
  thinking: 'Thinking…',
  acting: 'Acting on page…',
};

export default function Chat(): React.ReactElement {
  const messages = useStore((s) => s.messages);
  const loopStatus = useStore((s) => s.loopStatus);
  const srMode = useStore((s) => s.srMode);
  const { submit } = useLoop();
  const bottomRef = useRef<HTMLDivElement>(null);
  // Ref to the latest assistant message bubble — focused in SR mode for virtual-cursor handoff
  const latestAssistantRef = useRef<HTMLLIElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, loopStatus]);

  // SR mode: move focus to the latest assistant bubble so JAWS/NVDA/VoiceOver
  // picks it up via their virtual cursor after the assertive-region announcement.
  useEffect(() => {
    if (!srMode) return;
    const last = messages[messages.length - 1];
    if (last?.role !== 'assistant') return;
    // Brief delay — let the DOM paint and aria-live announcement fire first
    const id = setTimeout(() => {
      latestAssistantRef.current?.focus();
    }, 100);
    return () => clearTimeout(id);
  }, [messages.length, srMode]);

  const statusLabel = STATUS_LABEL[loopStatus] ?? '';

  return (
    <div className="flex flex-col flex-1 overflow-y-auto p-3 gap-3 min-h-0">
      {/* Polite status region — status messages for non-SR users' screen readers */}
      <div
        id="announce-region"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      />

      {/* Assertive answer region — SR mode delivers final answers here */}
      <div
        id="assertive-region"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
      />

      {messages.length === 0 ? (
        /* Welcome / empty state — disappears after first message */
        <EmptyState onSubmit={submit} />
      ) : (
        <ul role="log" aria-label="Conversation" className="flex flex-col gap-3 list-none p-0 m-0">
          {messages.map((msg, i) => {
            const isLatestAssistant =
              msg.role === 'assistant' && i === messages.length - 1;
            return (
              <li
                key={msg.id}
                ref={isLatestAssistant ? latestAssistantRef : null}
                tabIndex={isLatestAssistant && srMode ? -1 : undefined}
                aria-label={
                  msg.role === 'user'
                    ? `You said: ${msg.text}`
                    : `Screen Agent: ${msg.text}`
                }
                className={
                  msg.role === 'user'
                    ? 'self-end max-w-[85%] rounded-2xl rounded-br-sm px-3 py-2 bg-blue-700 text-white text-sm'
                    : 'self-start max-w-[85%] rounded-2xl rounded-bl-sm px-3 py-2 bg-gray-700 text-gray-100 text-sm'
                }
              >
                {msg.text}
              </li>
            );
          })}
        </ul>
      )}

      {statusLabel && (
        <p
          aria-live="polite"
          className="self-start text-xs text-green-400 italic animate-pulse"
        >
          {statusLabel}
        </p>
      )}

      <div ref={bottomRef} />
    </div>
  );
}
