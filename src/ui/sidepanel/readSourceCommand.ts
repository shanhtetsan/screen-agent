// "Read the source" — a bare, no-wake-phrase follow-up available after a
// grounded answer. Intercepted in useLoop.ts's submit() before the
// wake-phrase check, same pattern as goBackCommand.ts. Exact-match only,
// same strict-matching principle as goBackCommand.ts.
//
// Speaks the raw text of the single segment the MOST RECENT assistant
// message was grounded to (see qa.ts's answerQuestion / AnswerResult — a
// message only carries `source` when a heading match narrowed retrieval to
// exactly one segment). This is not a verified citation: it is literally the
// text that was retrieved and handed to the model as context for that
// answer, nothing more.

import { useStore } from './store';
import * as tts from './tts';
import { writePolite } from './hooks/useAnnounce';

const READ_SOURCE_PHRASE = 'read the source';

export function isReadSourceCommand(utterance: string): boolean {
  const normalized = utterance.trim().toLowerCase().replace(/[.,!?]+$/, '');
  return normalized === READ_SOURCE_PHRASE;
}

// Same dual-channel pattern as goBackCommand.ts's say(): writePolite feeds
// the user's own screen reader via aria-live when srMode is on, so Screen
// Agent's own chrome.tts speech (tts.speak) is skipped in that case to avoid
// two voices competing — tts.speak is never wired into the aria-live regions
// directly (see the TTS/aria-live separation this codebase relies on
// elsewhere).
function say(text: string, srMode: boolean): void {
  writePolite(text);
  if (!srMode) tts.speak(text);
}

export function runReadSourceCommand(): void {
  const { messages, srMode } = useStore.getState();
  const lastAssistantMessage = [...messages].reverse().find((m) => m.role === 'assistant');

  if (!lastAssistantMessage?.source) {
    say("I don't have a specific source for that.", srMode);
    return;
  }

  say(lastAssistantMessage.source.segmentText, srMode);
}
