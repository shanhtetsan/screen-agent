import React, { useEffect, useRef } from 'react';
import { initEngine } from '../../agent/llm';
import { useStore } from './store';
import { MessageType } from '../../shared/messages';
import Header from './components/Header';
import Chat from './components/Chat';
import Input from './components/Input';
import Toolbar from './components/Toolbar';
import * as tts from './tts';
import { useTabHistory } from './hooks/useTabHistory';

// Build version displayed in the footer.
// Kept as a constant so it's easy to bump during releases.
const VERSION = '0.1';

export default function App(): React.ReactElement {
  const setModelStatus = useStore((s) => s.setModelStatus);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const initialized = useRef(false);

  // Per-tab conversation history — load on mount, persist on each message, swap on tab switch.
  useTabHistory();

  // One-time init: model load + TTS prefs
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;

    tts.loadPrefs();

    initEngine().catch(() => {
      setModelStatus('error');
    });
  }, [setModelStatus]);

  // Keyboard command listener — receives messages from the background service worker
  useEffect(() => {
    function handleCommand(msg: Record<string, unknown>) {
      switch (msg.type) {
        case 'OPEN_MIC':
          // Programmatically click the mic button in Input (toggles start/stop)
          (document.getElementById('btn-voice') as HTMLButtonElement | null)?.click();
          break;
        case 'OPEN_QNA':
          (document.getElementById('chat-input') as HTMLInputElement | null)?.focus();
          break;
        case 'TOGGLE_SR_MODE':
          toggleSRMode();
          break;

        case MessageType.PAGE_NAVIGATED: {
          const { tabId } = msg as { tabId?: number };
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabId !== undefined && tabs[0]?.id !== tabId) return;
            const { loopStatus } = useStore.getState();
            if (loopStatus === 'idle') {
              chrome.runtime.sendMessage({ type: MessageType.EXTRACT_PAGE }).catch(() => {});
            }
          });
          break;
        }
      }
    }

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
      {/* ── App header — icon, title, live status badge ────────────────────── */}
      <Header />

      {/* ── Chat area — messages + agent trace ────────────────────────────── */}
      <Chat />

      {/* ── Input — mic toggle + text field + send ────────────────────────── */}
      <Input />

      {/* ── Toolbar — TTS controls + speed + SR mode ──────────────────────── */}
      <Toolbar />

      {/* ── Footer — version + research credit ────────────────────────────── */}
      <footer
        className="flex items-center justify-center px-3 py-1.5 border-t border-gray-800 flex-none"
        aria-label="Screen Agent version information"
      >
        <p className="text-[10px] text-gray-600 select-none">
          Screen Agent · v{VERSION} · research build
        </p>
      </footer>
    </div>
  );
}
