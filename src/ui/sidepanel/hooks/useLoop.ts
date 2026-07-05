import { useCallback } from 'react';
import { runLoop } from '../../../agent/loop';
import { useStore } from '../store';
import { useAnnounce, writePolite, writeAssertive } from './useAnnounce';
import * as tts from '../tts';
import { getDomain, getQuickActions } from '../quickActions';
import { tryVoiceCommand, type CommandSource } from '../voiceCommands';
import type { LoopStatus } from '../../../agent/loop';

const STATUS_TEXT: Record<LoopStatus, string> = {
  observing: 'Reading the page...',
  thinking: 'Thinking...',
  acting: 'Performing action...',
  done: '',
};

const PHASE_TEXT: Record<LoopStatus, string> = {
  observing: 'Reading page…',
  thinking: 'Thinking…',
  acting: 'Acting on page…',
  done: '',
};

export function useLoop() {
  const { announce } = useAnnounce();

  const submit = useCallback(
    async (utterance: string, source: CommandSource = 'text') => {
      // Settings/self-control commands ("Screen Agent stop", "SA slower",
      // "Screen Agent repeat", ...) are matched BEFORE the busy-guard below
      // and never reach the LLM — "Screen Agent stop" in particular must
      // work even while a task is actively running. Requires a wake phrase
      // ("Screen Agent" for voice, "Screen Agent" or "SA" for typed text) —
      // bare "stop"/"faster"/etc. no longer intercept anything.
      if (tryVoiceCommand(utterance, source)) return;

      const state = useStore.getState();
      if (state.loopStatus !== 'idle' || state.modelStatus !== 'ready') return;

      state.addMessage({ role: 'user', text: utterance });
      state.clearTrace();
      writePolite('Working on it.');
      if (!state.srMode) tts.speak('Working on it.');

      let result;
      try {
        result = await runLoop(utterance, {
          onStatus: (status: LoopStatus) => {
            useStore.getState().updateLoopStatus(status === 'done' ? 'idle' : status);
            useStore.getState().setCurrentPhase(PHASE_TEXT[status] ?? '');
            const msg = STATUS_TEXT[status];
            if (msg) announce(msg);
          },
          onStep: (_step, _action, res) => {
            if (!res.success) writePolite(`Could not complete: ${res.message}`);
          },
          onTraceStep: (traceStep) => {
            useStore.getState().addTraceStep(traceStep);
            // Announce every completed step (success or error) so BLV users hear
            // real-time progress. writePolite bypasses SR-mode suppression.
            writePolite(traceStep.label);
            if (!useStore.getState().srMode) tts.speak(traceStep.label);
          },
        });
      } catch (err) {
        // loop.ts already treats the common navigation race (Chrome closing the
        // message channel because a click caused a real page load) as a success
        // internally — an exception reaching here means something else went
        // wrong. Give an honest, specific message instead of always blaming
        // navigation, so genuine bugs aren't misdiagnosed as "just try again".
        const errText = String((err as Error)?.message ?? err).toLowerCase();
        const isConnectionIssue =
          errText.includes('receiving end does not exist') ||
          errText.includes('message port closed') ||
          errText.includes('port closed') ||
          errText.includes('could not establish connection');

        result = {
          success: false,
          message: isConnectionIssue
            ? "That didn't work. The page changed while I was processing. Try again."
            : `That didn't work. ${String((err as Error)?.message ?? err)} — try again, or rephrase the request.`,
          steps: 0,
        };
      } finally {
        useStore.getState().updateLoopStatus('idle');
        useStore.getState().setCurrentPhase('');
      }

      const { addMessage, srMode } = useStore.getState();

      if (result.cancelled) {
        // The "stop" voice command already cut speech instantly; this is the
        // single, deliberately terse confirmation that the task itself ended.
        addMessage({ role: 'assistant', text: 'Stopped.' });
        writePolite('Stopped.');
        if (!srMode) tts.speak('Stopped.');
      } else {
        addMessage({ role: 'assistant', text: result.message });
        if (srMode) {
          writeAssertive(result.message);
        } else {
          tts.speak(result.message);
        }
      }

      // Opt-in quick-action save prompt — only offered after a successful task,
      // and only if this exact phrase isn't already saved for this site. Never
      // saves automatically; the user must tap "Save" on the card in Chat.tsx.
      if (result.success) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const url = tabs[0]?.url;
          if (!url) return;
          let domain: string;
          try {
            domain = getDomain(url);
          } catch {
            return; // not a parseable http(s) URL
          }
          void getQuickActions(domain).then((existing) => {
            const normalized = utterance.trim().toLowerCase();
            const alreadySaved = existing.some(
              (a) => a.phrase.trim().toLowerCase() === normalized,
            );
            if (!alreadySaved) {
              useStore.getState().addSavePrompt(domain, utterance);
            }
          });
        });
      }
    },
    [announce],
  );

  return { submit };
}
