import { useCallback } from 'react';
import { runLoop } from '../../../agent/loop';
import { useStore } from '../store';
import { useAnnounce, writeAssertive } from './useAnnounce';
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
      announce(`Processing: ${utterance}`);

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
            if (!res.success) announce(`Could not complete step: ${res.message}`);
          },
          onTraceStep: (traceStep) => {
            useStore.getState().addTraceStep(traceStep);
            if (traceStep.status === 'done') {
              // Announce each successful step so BLV users hear real-time progress.
              // Written directly to the announce region (bypasses SR-mode suppression
              // in useAnnounce) so it works regardless of SR mode.
              const region = document.getElementById('announce-region');
              if (region) {
                region.textContent = '';
                requestAnimationFrame(() => {
                  requestAnimationFrame(() => { region.textContent = traceStep.label; });
                });
              }
            }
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
