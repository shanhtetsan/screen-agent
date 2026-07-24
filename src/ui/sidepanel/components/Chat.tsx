import React, { useEffect, useRef } from 'react';
import { useStore, type ChatMessage } from '../store';
import { saveQuickAction } from '../quickActions';
import { startGuidedFormSession, declineGuidedFormOffer, confirmSubmitClick } from '../guidedForm';
import { logEntry } from '../researchLog';
import EmptyState from './EmptyState';
import TracePanel from './TracePanel';

// Inline opt-in card — never saves automatically. Rendered in the message flow
// (not a blocking modal) so answering it doesn't interrupt further conversation.
function SavePromptCard({ msg }: { msg: ChatMessage }): React.ReactElement | null {
  const resolveSavePrompt = useStore((s) => s.resolveSavePrompt);
  if (!msg.savePrompt) return null;
  const { domain, phrase } = msg.savePrompt;

  async function handleSave() {
    await saveQuickAction(domain, phrase);
    resolveSavePrompt(msg.id, 'saved');
    void logEntry({ type: 'confirmation', promptType: 'quick_action_save', response: 'yes' });
  }

  function handleDismiss() {
    resolveSavePrompt(msg.id, 'dismissed');
    void logEntry({ type: 'confirmation', promptType: 'quick_action_save', response: 'no' });
  }

  return (
    <li
      aria-label={msg.text}
      className="self-start max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-gray-800 border border-gray-700 text-gray-100 text-base leading-snug shadow-sm flex flex-col gap-2"
    >
      <span>{msg.text}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleSave}
          aria-label={`Save "${phrase}" as a quick action for ${domain}`}
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
        >
          Save
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Don't save this as a quick action"
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
        >
          No thanks
        </button>
      </div>
    </li>
  );
}

// Same inline opt-in card pattern as SavePromptCard — rendered in the message
// flow, not a blocking modal, so declining doesn't interrupt further conversation.
function GuidedFormOfferCard({ msg }: { msg: ChatMessage }): React.ReactElement | null {
  if (!msg.guidedFormOffer) return null;

  return (
    <li
      aria-label={msg.text}
      className="self-start max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-gray-800 border border-gray-700 text-gray-100 text-base leading-snug shadow-sm flex flex-col gap-2"
    >
      <span>{msg.text}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => startGuidedFormSession(msg.guidedFormOffer!.fields, msg.id)}
          aria-label="Yes, walk through the form one field at a time"
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
        >
          Yes
        </button>
        <button
          type="button"
          onClick={() => declineGuidedFormOffer(msg.id)}
          aria-label="No, don't walk through the form"
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
        >
          No
        </button>
      </div>
    </li>
  );
}

function SubmitConfirmCard({ msg }: { msg: ChatMessage }): React.ReactElement | null {
  const resolveSubmitConfirm = useStore((s) => s.resolveSubmitConfirm);
  if (!msg.submitConfirm) return null;

  return (
    <li
      aria-label={msg.text}
      className="self-start max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-gray-800 border border-gray-700 text-gray-100 text-base leading-snug shadow-sm flex flex-col gap-2"
    >
      <span>{msg.text}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void confirmSubmitClick(msg.id)}
          aria-label={`Yes, click '${msg.submitConfirm.candidateLabel}'`}
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
        >
          Yes
        </button>
        <button
          type="button"
          onClick={() => {
            resolveSubmitConfirm(msg.id, 'no');
            void logEntry({ type: 'confirmation', promptType: 'submit_confirm', response: 'no' });
          }}
          aria-label="No, don't submit"
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400"
        >
          No
        </button>
      </div>
    </li>
  );
}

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
      {/* announce-region / assertive-region live in App.tsx, rendered
          unconditionally so they exist on every screen, not just this one. */}

      {messages.length === 0 ? (
        <EmptyState />
      ) : (
        <ul
          role="log"
          aria-label="Conversation"
          className="flex flex-col gap-2.5 list-none p-0 m-0"
        >
          {messages.map((msg, i) => {
            if (msg.role === 'save-prompt') {
              return <SavePromptCard key={msg.id} msg={msg} />;
            }
            if (msg.role === 'guided-form-offer') {
              return <GuidedFormOfferCard key={msg.id} msg={msg} />;
            }
            if (msg.role === 'submit-confirm') {
              return <SubmitConfirmCard key={msg.id} msg={msg} />;
            }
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
                    ? 'self-end max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 bg-green-700/80 text-white text-base leading-snug shadow-sm'
                    : 'self-start max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-gray-700/80 text-gray-100 text-base leading-snug shadow-sm'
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
