import React, { useEffect, useRef, useState } from 'react';
import { initEngine } from '../../agent/llm';
import { useStore } from './store';
import { MessageType } from '../../shared/messages';
import Header from './components/Header';
import Chat from './components/Chat';
import SpeakingBar from './components/SpeakingBar';
import Input from './components/Input';
import Onboarding from './components/Onboarding';
import MainMenu, { type MainScreen } from './components/MainMenu';
import CapabilitiesScreen from './components/CapabilitiesScreen';
import QuickActionsScreen from './components/QuickActionsScreen';
import ChatHistory from './components/ChatHistory';
import Settings from './components/Settings';
import About from './components/About';
import * as tts from './tts';
import { useTabHistory } from './hooks/useTabHistory';
import { useModelProgressAnnouncer } from './hooks/useModelProgressAnnouncer';
import { useMicPermissionAnnouncer } from './hooks/useMicPermissionAnnouncer';
import { writePolite } from './hooks/useAnnounce';
import { loadOnboardingComplete, clearOnboardingComplete } from './onboarding';
import { logEntry } from './researchLog';

const SCREEN_TITLES: Record<MainScreen, string> = {
  chat: 'Screen Agent',
  capabilities: 'Capabilities',
  quickActions: 'Quick Actions',
  chatHistory: 'Chat History',
  settings: 'Settings',
  about: 'About',
};

export default function App(): React.ReactElement {
  const setModelStatus = useStore((s) => s.setModelStatus);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const initialized = useRef(false);

  // null = not yet loaded from storage; the model/TTS init below runs regardless
  // of onboarding state so the model is ready by the time onboarding finishes.
  const [onboardingDone, setOnboardingDone] = useState<boolean | null>(null);

  const [mainScreen, setMainScreen] = useState<MainScreen>('chat');
  const firstRenderRef = useRef(true);

  useEffect(() => {
    loadOnboardingComplete().then(setOnboardingDone);
  }, []);

  // Research session logging (opt-in, see researchLog.ts) — mark the start of
  // a session once the user reaches the main app, whether onboarding just
  // finished or was already complete. No-ops entirely when logging is off.
  const sessionLoggedRef = useRef(false);
  useEffect(() => {
    if (onboardingDone !== true || sessionLoggedRef.current) return;
    sessionLoggedRef.current = true;
    void logEntry({ type: 'session_start' });
  }, [onboardingDone]);

  // Model download/ready announcements — must keep firing no matter which
  // screen is showing, so this is called unconditionally here rather than
  // living inside Toolbar (which is hidden on non-chat screens).
  useModelProgressAnnouncer();

  // Mic-permission-change announcements — same reasoning: must fire regardless
  // of the active screen, so it lives in a standalone hook, not a visible component.
  useMicPermissionAnnouncer();

  // Announce screen changes and move focus to the back button so keyboard/SR
  // users land somewhere useful — mirrors the focus-management pattern used
  // in Onboarding.tsx. Skipped on first render (nothing to announce yet).
  useEffect(() => {
    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      return;
    }
    writePolite(`${SCREEN_TITLES[mainScreen]} screen.`);
    if (mainScreen !== 'chat') {
      (document.getElementById('btn-back') as HTMLButtonElement | null)?.focus();
    }
  }, [mainScreen]);

  function handleReplayOnboarding() {
    clearOnboardingComplete();
    setMainScreen('chat');
    setOnboardingDone(false);
  }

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
        case 'TOGGLE_TTS_PAUSE':
          // No-op if nothing is speaking or paused — same as the SpeakingBar button.
          if (tts.isPaused()) tts.resume();
          else if (tts.isSpeaking()) tts.pause();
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

  const isChatScreen = mainScreen === 'chat';

  return (
    <>
      {/* Polite aria-live region — status + trace step announcements. Rendered
          here, unconditionally, rather than inside Chat.tsx or Onboarding.tsx —
          those each used to carry their own copy, which went missing whenever
          Chat.tsx unmounted (every non-chat screen) or Onboarding.tsx unmounted
          (after setup finished), silently dropping writePolite/writeAssertive
          calls. Exactly one pair exists in the DOM now, on every screen. */}
      <div
        id="announce-region"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      />

      {/* Assertive region — final answers in SR mode */}
      <div
        id="assertive-region"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
      />

      {onboardingDone === null ? (
        // Wait for the storage read before deciding — avoids a flash of the
        // main UI for first-run users while the flag is still loading.
        null
      ) : !onboardingDone ? (
        <Onboarding onComplete={() => setOnboardingDone(true)} />
      ) : (
        <div className="flex flex-col h-screen bg-gray-900 text-white overflow-hidden">
          {/* ── App header — icon/back button, title, live status badge ──── */}
          <Header
            title={SCREEN_TITLES[mainScreen]}
            onBack={isChatScreen ? undefined : () => setMainScreen('chat')}
          />

          {isChatScreen ? (
            <>
              {/* ── Chat area — messages + agent trace ──────────────────── */}
              <Chat />

              {/* ── Speaking bar — transient, only while TTS is active ───── */}
              <SpeakingBar />

              {/* ── Input — mic toggle + text field + send ───────────────── */}
              <Input />

              {/* ── Persistent menu — capabilities, quick actions, etc ───── */}
              <MainMenu onNavigate={setMainScreen} />
            </>
          ) : mainScreen === 'capabilities' ? (
            <CapabilitiesScreen />
          ) : mainScreen === 'quickActions' ? (
            <QuickActionsScreen />
          ) : mainScreen === 'chatHistory' ? (
            <ChatHistory />
          ) : mainScreen === 'settings' ? (
            <Settings onReplayOnboarding={handleReplayOnboarding} />
          ) : (
            <About />
          )}
        </div>
      )}
    </>
  );
}
