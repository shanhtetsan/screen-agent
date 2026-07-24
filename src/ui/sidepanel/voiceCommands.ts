// Pre-LLM voice/text settings commands — self-control phrases that must never
// reach the model. Matched in useLoop.ts's submit(), BEFORE runLoop() is
// invoked and before the busy-guard, so "Screen Agent stop" works even while
// a task is already running.
//
// Wake phrase required: a bare "stop"/"faster"/etc is no longer enough — the
// utterance must be prefixed with "Screen Agent" (voice or text) or "SA"
// (text only; typing has no transcription risk, so the shorthand is safe
// there, but accepting it from speech would raise false-positive risk from a
// two-letter ASR result). Without a matching wake phrase, tryVoiceCommand
// returns false and the utterance flows through as a normal page task —
// this is what lets "stop the video on this page" through untouched, and
// also means bare "stop" while SA is speaking no longer intercepts it.

import { useStore } from './store';
import * as tts from './tts';
import { writePolite, writeAssertive } from './hooks/useAnnounce';
import { requestLoopCancel } from '../../agent/loop';

const RATE_MIN = 0.5;
const RATE_MAX = 2.0;
const RATE_STEP = 0.2;

export type CommandSource = 'voice' | 'text';

// Returns the command portion after a valid wake phrase, or null if the
// utterance doesn't start with one — matching is strict (the wake phrase +
// command must be the WHOLE utterance, not a prefix of a longer sentence),
// with allowances only for pause punctuation after the wake phrase and an
// optional trailing "please".
//
// The separator between wake phrase and command tolerates ANY mix of
// whitespace and terminal punctuation (., !, ?, or repeats like "..."), not
// just a single comma — Chrome's Web Speech API auto-inserts punctuation
// based on speech cadence, and a natural pause after "Screen Agent" before a
// less-rehearsed single word like "repeat" commonly produces a transcript
// like "Screen Agent. Repeat." A comma-only separator silently dropped these
// as unmatched, so "Screen Agent repeat" worked but "Screen Agent. Repeat."
// fell through to the LLM as a garbled page task. Loosening only the
// separator (not the command-set matching itself, which stays exact) can't
// introduce false positives: a real task like "Screen agent, can you scroll
// down" still isn't in any command Set below, so it still flows through.
function stripWakePhrase(utterance: string, source: CommandSource): string | null {
  const normalized = utterance.trim().toLowerCase().replace(/[.,!?]+$/, '');
  const prefixes = source === 'voice' ? ['screen agent'] : ['screen agent', 'sa'];
  for (const prefix of prefixes) {
    const pattern = new RegExp(`^${prefix}[\\s.,!?]+(.+?)(?:\\s+please)?$`, 'i');
    const match = normalized.match(pattern);
    if (match) return match[1].trim();
  }
  return null;
}

// A leading "please" on the command portion itself (e.g. "Screen Agent please
// stop") — trailing "please" is already handled inside stripWakePhrase.
function normalize(raw: string): string {
  return raw.replace(/^please\s+/, '').trim();
}

// Pure predicate — true if `utterance` is prefixed with a valid wake phrase
// for this source, regardless of whether what follows is a recognized
// command. Input.tsx uses this to decide what the UI lets through while the
// loop is busy (see its isBusy handling); it is deliberately permissive
// (wake phrase only, not full command matching) because tryVoiceCommand below
// still does the authoritative match once submit() is actually called, and
// useLoop.ts's own busy-guard still blocks anything that isn't a recognized
// command — so a wake-phrase-prefixed ordinary task (e.g. "Screen Agent,
// scroll down") is let through here but still correctly falls through to
// that busy-guard and never queues a second task.
export function hasWakePhrase(utterance: string, source: CommandSource): boolean {
  return stripWakePhrase(utterance, source) !== null;
}

const STOP = new Set(['stop', 'stop speaking']);
const QUIET = new Set(['quiet', 'stop talking', 'mute']);
const PAUSE = new Set(['pause']);
const RESUME = new Set(['continue', 'resume']);
const SLOWER = new Set(['slower', 'slow down']);
const FASTER = new Set(['faster', 'speed up']);
const NORMAL_SPEED = new Set(['normal speed']);
const SR_ON = new Set([
  'turn on screen reader mode',
  'screen reader mode on',
  'enable screen reader mode',
]);
const SR_OFF = new Set([
  'turn off screen reader mode',
  'screen reader mode off',
  'disable screen reader mode',
]);
const REPEAT = new Set(['repeat', 'say that again', 'repeat that']);

// writePolite always fires; tts.speak only when TTS is the active channel (SR
// mode off) — mirrors the channel rule used everywhere else in the app.
function say(text: string, srMode: boolean): void {
  writePolite(text);
  if (!srMode) tts.speak(text);
}

// Rate-change confirmation only: if speech was already in progress at the
// moment the command fired, voicing the confirmation via tts.speak() would
// interrupt it (speak() always stops-then-speaks) — so announce via
// writePolite() only, same as any other silent-but-heard status change. If
// nothing was playing, there's nothing to interrupt, so behave like say().
function announceRateChange(text: string, srMode: boolean, wasSpeaking: boolean): void {
  if (wasSpeaking) {
    writePolite(text);
  } else {
    say(text, srMode);
  }
}

function clampRate(rate: number): number {
  const rounded = Math.round(rate * 10) / 10;
  return Math.min(RATE_MAX, Math.max(RATE_MIN, rounded));
}

/**
 * Returns true if the utterance was handled as a settings command — caller
 * must treat this as a terminal outcome for the utterance (no runLoop call,
 * no chat message). Returns false for everything else: utterances with no
 * wake phrase at all, and utterances that have the wake phrase but aren't
 * followed by an exact command (e.g. "Screen Agent, can you stop the music
 * on this page" — both flow through as normal page tasks).
 */
export function tryVoiceCommand(rawUtterance: string, source: CommandSource): boolean {
  const stripped = stripWakePhrase(rawUtterance, source);
  if (stripped === null) return false; // no wake phrase — not a self-control command

  const phrase = normalize(stripped);
  const { srMode, loopStatus, messages } = useStore.getState();

  if (STOP.has(phrase)) {
    tts.stop();
    if (loopStatus !== 'idle') {
      // Don't announce here — the in-flight runLoop() will exit at its next
      // cancellation checkpoint and useLoop.ts announces "Stopped." exactly
      // once from that result, avoiding a double announcement.
      requestLoopCancel();
    } else {
      say('Stopped.', srMode);
    }
    return true;
  }

  if (QUIET.has(phrase)) {
    tts.stop(); // silence is the confirmation; any running task continues
    return true;
  }

  if (PAUSE.has(phrase)) {
    tts.pause();
    return true;
  }

  if (RESUME.has(phrase)) {
    tts.resume(); // speech resuming is the confirmation
    return true;
  }

  if (SLOWER.has(phrase) || FASTER.has(phrase)) {
    const wasSpeaking = tts.isSpeaking();
    const delta = SLOWER.has(phrase) ? -RATE_STEP : RATE_STEP;
    const next = clampRate(useStore.getState().ttsRate + delta);
    useStore.getState().setTTSRate(next);
    announceRateChange(`Speed ${next.toFixed(1)}`, srMode, wasSpeaking);
    return true;
  }

  if (NORMAL_SPEED.has(phrase)) {
    const wasSpeaking = tts.isSpeaking();
    useStore.getState().setTTSRate(1.0);
    announceRateChange('Normal speed.', srMode, wasSpeaking);
    return true;
  }

  if (SR_ON.has(phrase)) {
    if (srMode) {
      writePolite('Screen reader mode is already on.');
    } else {
      useStore.getState().toggleSRMode();
      writePolite('Screen reader mode on.');
    }
    return true;
  }

  if (SR_OFF.has(phrase)) {
    if (!srMode) {
      writePolite('Screen reader mode is already off.');
      tts.speak('Screen reader mode is already off.');
    } else {
      useStore.getState().toggleSRMode();
      writePolite('Screen reader mode off.');
      tts.speak('Screen reader mode off.'); // TTS is now the active channel
    }
    return true;
  }

  if (REPEAT.has(phrase)) {
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    if (lastAssistant) {
      if (srMode) writeAssertive(lastAssistant.text);
      else tts.speak(lastAssistant.text);
    } else {
      say("There's nothing to repeat yet.", srMode);
    }
    return true;
  }

  return false;
}
