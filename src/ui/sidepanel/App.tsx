import React, { useEffect, useRef } from 'react';
import { initEngine } from '../../agent/llm';
import { useStore } from './store';
import ModelStatus from './components/ModelStatus';
import Chat from './components/Chat';
import Input from './components/Input';
import TTSControls from './components/TTSControls';
import * as tts from './tts';

export default function App(): React.ReactElement {
  const setModelStatus = useStore((s) => s.setModelStatus);
  const setModelProgress = useStore((s) => s.setModelProgress);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const initialized = useRef(false);

  // One-time init: model load + TTS prefs
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;

    tts.loadPrefs(); // load saved rate/pitch from storage

    initEngine()
      .then(() => {
        setModelStatus('ready');
        setModelProgress(1);
      })
      .catch(() => {
        setModelStatus('error');
      });
  }, [setModelStatus, setModelProgress]);

  // Keyboard command listener — receives messages from the background service worker
  // when the user presses a registered keyboard shortcut (Alt+Shift+Q, etc.).
  useEffect(() => {
    function handleCommand(msg: Record<string, unknown>) {
      switch (msg.type) {
        case 'ACTIVATE_VOICE':
          // Programmatically click the mic button in Input
          (document.getElementById('btn-voice') as HTMLButtonElement | null)?.click();
          break;
        case 'OPEN_QNA':
          // Focus the text input (there's only one panel in the new build)
          (document.getElementById('chat-input') as HTMLInputElement | null)?.focus();
          break;
        case 'TOGGLE_SR_MODE':
          toggleSRMode();
          break;
      }
    }

    // Chrome runtime message listener — receives broadcasts from the background
    const listener = (msg: unknown) => {
      if (typeof msg === 'object' && msg !== null) {
        handleCommand(msg as Record<string, unknown>);
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [toggleSRMode]);

  return (
    <div className="flex flex-col h-screen bg-gray-900 text-white overflow-hidden">
      <ModelStatus />
      <Chat />
      <Input />
      <TTSControls />
    </div>
  );
}
