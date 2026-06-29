import { useCallback } from 'react';
import { runLoop } from '../../../agent/loop';
import { useStore } from '../store';
import { useAnnounce, writePolite, writeAssertive } from './useAnnounce';
import * as tts from '../tts';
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
    async (utterance: string) => {
      const state = useStore.getState();
      if (state.loopStatus !== 'idle' || state.modelStatus !== 'ready') return;

      state.addMessage({ role: 'user', text: utterance });
      state.clearTrace();
      writePolite('Working on it.');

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
          },
        });
      } catch (err) {
        result = {
          success: false,
          message: 'The page navigated before the action finished. Try again.',
          steps: 0,
        };
      } finally {
        useStore.getState().updateLoopStatus('idle');
        useStore.getState().setCurrentPhase('');
      }

      const { addMessage, srMode } = useStore.getState();
      addMessage({ role: 'assistant', text: result.message });

      if (srMode) {
        writeAssertive(result.message);
      } else {
        tts.speak(result.message);
      }
    },
    [announce],
  );

  return { submit };
}
