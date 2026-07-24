// "Where am I" — a safety-net orientation command, no wake phrase, no LLM
// involvement. Same bare/exact-match treatment as goBackCommand.ts and
// readSourceCommand.ts, and intercepted at the same point in useLoop.ts's
// submit() — before the busy-guard, so it also answers mid-task.
//
// Answers deterministically from: page title + nearest heading (content
// script, viewport-based scrollspy — see headings.ts's findNearestHeadingText)
// + last completed action (most recent assistant message, same source
// readSourceCommand.ts already reads) + total section count. Never touches
// the model.

import { useStore } from './store';
import * as tts from './tts';
import { writePolite } from './hooks/useAnnounce';
import { getActiveTabId, sendToTab } from './chromeTab';
import { MessageType } from '../../shared/messages';
import type { WhereAmIResult } from '../../shared/messages';

const WHERE_AM_I_PHRASES = new Set(['where am i', 'where am i now']);

export function isWhereAmICommand(utterance: string): boolean {
  const normalized = utterance.trim().toLowerCase().replace(/[.,!?]+$/, '');
  return WHERE_AM_I_PHRASES.has(normalized);
}

function say(text: string, srMode: boolean): void {
  writePolite(text);
  if (!srMode) tts.speak(text);
}

export async function runWhereAmICommand(): Promise<void> {
  const { srMode, messages } = useStore.getState();

  let tabId: number;
  try {
    tabId = await getActiveTabId();
  } catch {
    say("I can't tell — no active page found.", srMode);
    return;
  }

  let pageInfo: WhereAmIResult | undefined;
  try {
    pageInfo = await sendToTab<WhereAmIResult>(tabId, { type: MessageType.WHERE_AM_I });
  } catch {
    say("I can't tell — the page isn't reachable right now. Try reloading it.", srMode);
    return;
  }

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const sectionCount = pageInfo?.sectionCount ?? 0;

  const parts: string[] = [
    pageInfo?.title ? `You're on ${pageInfo.title}.` : "I couldn't read this page's title.",
  ];
  if (pageInfo?.nearestHeading) parts.push(`Near "${pageInfo.nearestHeading}".`);
  if (lastAssistant) parts.push(`Last action: ${lastAssistant.text}`);
  parts.push(sectionCount === 1 ? '1 section on this page.' : `${sectionCount} sections on this page.`);

  say(parts.join(' '), srMode);
}
