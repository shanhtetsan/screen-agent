import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { writePolite } from '../hooks/useAnnounce';
import { saveOnboardingComplete } from '../onboarding';
import Logo from './Logo';
import CapabilityGrid from './CapabilityGrid';
import * as tts from '../tts';

// Onboarding runs before the user has told us (screen 3) whether they use a screen
// reader, so — unlike the rest of the app, where writePolite/writeAssertive are
// aria-live-only and TTS is reserved for deliberate moments — onboarding also speaks
// each screen aloud. tts.speak() already no-ops once toggleSRMode() disables it
// (see handleSRChoice below), so screen 4 falls silent automatically for anyone who
// picks "Yes, screen reader" on screen 3.
function say(text: string): void {
  writePolite(text);
  tts.speak(text);
}

type Screen = 1 | 2 | 3 | 4;

// Waits for the current screen's announcement to finish speaking before switching
// screens — tts.speak() always stop()s any in-progress utterance (see tts.ts), so
// switching immediately would cut the current screen's speech off mid-sentence.
// Capped so a stuck tts callback can't strand onboarding indefinitely.
function transitionAfterSpeech(next: Screen, setScreen: (s: Screen) => void, onSettled?: () => void): void {
  const start = Date.now();
  const wait = setInterval(() => {
    if (!tts.isSpeaking() || Date.now() - start > 6000) {
      clearInterval(wait);
      setScreen(next);
      onSettled?.();
    }
  }, 150);
}

const SCREEN_LABELS: Record<Screen, string> = {
  1: 'Welcome',
  2: 'Microphone permission',
  3: 'Screen reader companion mode',
  4: 'Setup complete',
};

// Shared shell for each onboarding screen — heading, live-region wrapper, focus target.
function ScreenShell({
  screen,
  children,
}: {
  screen: Screen;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      role="region"
      aria-live="polite"
      aria-label={SCREEN_LABELS[screen]}
      className="flex flex-col items-center gap-5 text-center max-w-xs mx-auto"
    >
      {children}
    </div>
  );
}

const primaryBtnCls =
  'w-full rounded-xl px-4 py-2.5 text-sm font-semibold bg-green-600 text-white ' +
  'hover:bg-green-500 active:bg-green-700 transition-colors ' +
  'focus:outline-none focus:ring-2 focus:ring-green-400 ' +
  'disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-green-600';

const secondaryBtnCls =
  'w-full rounded-xl px-4 py-2.5 text-sm font-medium bg-gray-700 text-gray-200 ' +
  'hover:bg-gray-600 active:bg-gray-500 transition-colors ' +
  'focus:outline-none focus:ring-2 focus:ring-green-400 ' +
  'disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-gray-700';

export default function Onboarding({ onComplete }: { onComplete: () => void }): React.ReactElement {
  const [screen, setScreen] = useState<Screen>(1);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const srMode = useStore((s) => s.srMode);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const firstBtnRef = useRef<HTMLButtonElement>(null);

  // Shared entry point for every forward transition — disables the triggering
  // buttons until the current screen's speech has finished (or the safety cap hits).
  function goToScreen(next: Screen) {
    setIsTransitioning(true);
    transitionAfterSpeech(next, setScreen, () => setIsTransitioning(false));
  }

  // Focus the primary action on every screen change so keyboard/SR users land somewhere useful.
  useEffect(() => {
    firstBtnRef.current?.focus();
  }, [screen]);

  // Screen-entry announcements — spoken via TTS as well as aria-live (see `say` above).
  useEffect(() => {
    switch (screen) {
      case 1:
        say(
          'Welcome to Screen Agent. Typed input and how Screen Agent decides what to do ' +
          'stay on your device. Voice input is transcribed using your browser\'s built-in ' +
          'speech service, which sends audio off-device for that step only.',
        );
        break;
      case 2:
        say(
          'Enable microphone. When you speak, audio is sent to your browser\'s built-in ' +
          'speech service to be transcribed. Everything after that — deciding what to do ' +
          '— stays on your device.',
        );
        break;
      case 3:
        say('Screen reader companion mode. Are you using a screen reader such as NVDA, JAWS, VoiceOver, or TalkBack?');
        break;
      case 4:
        say(
          'All set. Screen Agent can summarize pages, fill forms, navigate sections, ' +
          'answer questions, read content aloud, and find text. You can also say ' +
          '"Screen Agent stop" anytime to interrupt it. Press Get started to begin.',
        );
        break;
    }
  }, [screen]);

  async function handleEnableMic() {
    setIsTransitioning(true);
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop()); // only need the permission grant, not a live stream
        say('Microphone enabled. You can now use voice input.');
      }
    } catch {
      say('Microphone permission was not granted. You can still type your requests.');
    } finally {
      goToScreen(3);
    }
  }

  function handleSRChoice(wantsSRMode: boolean) {
    if (wantsSRMode !== srMode) toggleSRMode();
    goToScreen(4);
  }

  function finish() {
    saveOnboardingComplete();
    onComplete();
  }

  return (
    <div className="flex flex-col h-screen bg-gray-900 text-white overflow-hidden items-center justify-center px-6 py-8">
      {/* announce-region / assertive-region live in App.tsx, rendered
          unconditionally so writePolite/writeAssertive work during onboarding too. */}

      {screen === 1 && (
        <ScreenShell screen={1}>
          <Logo size={52} />
          <h1 className="text-lg font-semibold">Welcome to Screen Agent</h1>
          <p className="text-sm text-gray-300 leading-snug">
            Typed input and how Screen Agent decides what to do stay on your device — no
            cloud server is involved in that. Voice input is transcribed using your
            browser's built-in speech service, which sends audio off-device for that step
            only.
          </p>
          <button
            ref={firstBtnRef}
            type="button"
            className={primaryBtnCls}
            disabled={isTransitioning}
            aria-disabled={isTransitioning}
            onClick={() => goToScreen(2)}
          >
            Next
          </button>
        </ScreenShell>
      )}

      {screen === 2 && (
        <ScreenShell screen={2}>
          <h1 className="text-lg font-semibold">Enable Microphone</h1>
          <p className="text-sm text-gray-300 leading-snug">
            When you speak, audio is sent to your browser's built-in speech service to be
            transcribed. Everything after that — deciding what to do — stays on your
            device. You can always type instead.
          </p>
          <button
            ref={firstBtnRef}
            type="button"
            className={primaryBtnCls}
            disabled={isTransitioning}
            aria-disabled={isTransitioning}
            onClick={handleEnableMic}
          >
            Enable microphone
          </button>
          <button
            type="button"
            className={secondaryBtnCls}
            disabled={isTransitioning}
            aria-disabled={isTransitioning}
            onClick={() => goToScreen(3)}
          >
            Skip for now
          </button>
        </ScreenShell>
      )}

      {screen === 3 && (
        <ScreenShell screen={3}>
          <h1 className="text-lg font-semibold">Screen Reader</h1>
          <p className="text-sm text-gray-300 leading-snug">
            Are you using a screen reader, like NVDA, JAWS, VoiceOver, or TalkBack? Companion
            mode swaps spoken responses for screen-reader-friendly announcements you navigate at
            your own pace.
          </p>
          <button
            ref={firstBtnRef}
            type="button"
            className={primaryBtnCls}
            disabled={isTransitioning}
            aria-disabled={isTransitioning}
            onClick={() => handleSRChoice(true)}
          >
            Yes, turn on companion mode
          </button>
          <button
            type="button"
            className={secondaryBtnCls}
            disabled={isTransitioning}
            aria-disabled={isTransitioning}
            onClick={() => handleSRChoice(false)}
          >
            No, use spoken responses
          </button>
        </ScreenShell>
      )}

      {screen === 4 && (
        <ScreenShell screen={4}>
          <h1 className="text-lg font-semibold">All Set!</h1>
          <p className="text-sm text-gray-300 leading-snug">Here's what Screen Agent can help with:</p>
          <CapabilityGrid />
          <button ref={firstBtnRef} type="button" className={primaryBtnCls} onClick={finish}>
            Get started
          </button>
        </ScreenShell>
      )}
    </div>
  );
}
