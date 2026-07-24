// "Go back" / "undo that" — a safety-net command that must work instantly,
// with no wake phrase and no LLM involvement. Intercepted in useLoop.ts's
// submit() BEFORE the wake-phrase check (tryVoiceCommand) and before the
// normal task loop. Exact-match only (same strict-matching principle used
// by voiceCommands.ts) — low collision risk, and "go back" said mid-sentence
// about something else should fall through to the normal task path instead.

import { useStore } from './store';
import * as tts from './tts';
import { writePolite } from './hooks/useAnnounce';
import { getActiveTabId, sendToTab } from './chromeTab';
import { MessageType } from '../../shared/messages';
import { SETTLE_DELAY_MS } from '../../shared/constants';

const GO_BACK_PHRASES = new Set(['go back', 'undo that']);

const waitMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function isGoBackCommand(utterance: string): boolean {
  const normalized = utterance.trim().toLowerCase().replace(/[.,!?]+$/, '');
  return GO_BACK_PHRASES.has(normalized);
}

function say(text: string, srMode: boolean): void {
  writePolite(text);
  if (!srMode) tts.speak(text);
}

// Calls chrome.tabs.goBack and resolves to whether it actually navigated back.
function goBackTab(tabId: number): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.tabs.goBack(tabId, () => {
      resolve(!chrome.runtime.lastError);
    });
  });
}

export async function runGoBackCommand(): Promise<void> {
  const { srMode } = useStore.getState();

  let tabId: number;
  try {
    tabId = await getActiveTabId();
  } catch {
    say("There's nothing to go back to.", srMode);
    return;
  }

  const didGoBack = await goBackTab(tabId);
  if (!didGoBack) {
    say("There's nothing to go back to.", srMode);
    return;
  }

  await waitMs(SETTLE_DELAY_MS);

  // Lightweight extraction just for the new page's title — not a full runLoop.
  // Honest degradation: if the content script can't be reached (page still
  // loading), announce the bare fact that we went back rather than guessing.
  try {
    const pageData = await sendToTab<{ title?: string }>(tabId, { type: MessageType.EXTRACT_PAGE });
    const title = pageData?.title;
    say(title ? `Went back. You're now on ${title}.` : 'Went back.', srMode);
  } catch {
    say('Went back.', srMode);
  }
}
