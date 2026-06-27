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

export function useLoop() {
  const { announce } = useAnnounce();

  const submit = useCallback(
    async (utterance: string) => {
      const state = useStore.getState();
      if (state.loopStatus !== 'idle' || state.modelStatus !== 'ready') return;

      state.addMessage({ role: 'user', text: utterance });
      announce(`Processing: ${utterance}`);

      let result;
      try {
        result = await runLoop(utterance, {
          onStatus: (status: LoopStatus) => {
            useStore.getState().updateLoopStatus(status === 'done' ? 'idle' : status);
            const msg = STATUS_TEXT[status];
            if (msg) announce(msg);
          },
          onStep: (_step, _action, res) => {
            if (!res.success) announce(`Could not complete step: ${res.message}`);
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
      }

      const { addMessage, srMode } = useStore.getState();
      addMessage({ role: 'assistant', text: result.message });

      // TTS output — route based on SR mode:
      // • Normal mode: chrome.tts speaks the answer
      // • SR mode: write to assertive aria-live region; focus management
      //   is handled by Chat component watching srMode + new assistant messages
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
