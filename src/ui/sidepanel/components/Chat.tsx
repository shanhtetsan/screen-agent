import React, { useEffect, useRef } from 'react';
import { useStore } from '../store';
import EmptyState from './EmptyState';
import TracePanel from './TracePanel';

export default function Chat(): React.ReactElement {
  const messages = useStore((s) => s.messages);
  const srMode = useStore((s) => s.srMode);
  const traceSteps = useStore((s) => s.traceSteps);
  const currentPhase = useStore((s) => s.currentPhase);
  const bottomRef = useRef<HTMLDivElement>(null);
  const latestAssistantRef = useRef<HTMLLIElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, traceSteps.length, currentPhase]);

  // SR mode: move focus to the latest assistant bubble so JAWS/NVDA/VoiceOver
  // picks it up via their virtual cursor after the assertive-region announcement.
  useEffect(() => {
    if (!srMode) return;
    const last = messages[messages.length - 1];
    if (last?.role !== 'assistant') return;
    const id = setTimeout(() => {
      latestAssistantRef.current?.focus();
    }, 100);
    return () => clearTimeout(id);
  }, [messages.length, srMode]);

  const showTrace = traceSteps.length > 0 || !!currentPhase;

  return (
    <div className="flex flex-col flex-1 overflow-y-auto px-3 py-3 gap-3 min-h-0">
      {/* Polite aria-live region — status + trace step announcements */}
      <div
        id="announce-region"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      />

      {/* Assertive region — final answers in SR mode */}
      <div
        id="assertive-region"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
      />

      {messages.length === 0 ? (
        <EmptyState />
      ) : (
        <ul
          role="log"
          aria-label="Conversation"
          className="flex flex-col gap-2.5 list-none p-0 m-0"
        >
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
                    ? 'self-end max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 bg-green-700/80 text-white text-sm leading-snug shadow-sm'
                    : 'self-start max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-gray-700/80 text-gray-100 text-sm leading-snug shadow-sm'
                }
              >
                {msg.text}
              </li>
            );
          })}
        </ul>
      )}

      {/* Agent trace — visible while working and after completion until next run */}
      {showTrace && (
        <TracePanel steps={traceSteps} currentPhase={currentPhase} />
      )}

      <div ref={bottomRef} />
    </div>
  );
}
