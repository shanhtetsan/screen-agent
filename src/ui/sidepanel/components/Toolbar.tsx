import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { useAnnounce } from '../hooks/useAnnounce';
import * as tts from '../tts';

// ── Mic permission ────────────────────────────────────────────────────────────

type PermState = 'granted' | 'denied' | 'prompt' | 'unknown';

function useMicPermission(): PermState {
  const [perm, setPerm] = useState<PermState>('unknown');
  useEffect(() => {
    if (!navigator.permissions) return;
    navigator.permissions
      .query({ name: 'microphone' as PermissionName })
      .then((status) => {
        setPerm(status.state as PermState);
        status.addEventListener('change', () => setPerm(status.state as PermState));
      })
      .catch(() => setPerm('unknown'));
  }, []);
  return perm;
}

// ── Status dot ────────────────────────────────────────────────────────────────

function Dot({ color }: { color: 'green' | 'amber' | 'red' | 'gray' }): React.ReactElement {
  const cls: Record<string, string> = {
    green: 'bg-green-400',
    amber: 'bg-amber-400 animate-pulse',
    red: 'bg-red-400',
    gray: 'bg-gray-500 animate-pulse',
  };
  return (
    <span
      aria-hidden="true"
      className={`inline-block w-2 h-2 rounded-full flex-none ${cls[color]}`}
    />
  );
}

// ── Tooltip wrapper ───────────────────────────────────────────────────────────
// Visual-only: appears on hover and on keyboard focus-within. The button's
// aria-label is the accessible name; this tooltip serves sighted keyboard users.

function Tip({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="relative group">
      {children}
      <span
        className={[
          'pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5',
          'px-2 py-1 text-[11px] leading-none text-white',
          'bg-gray-900 border border-gray-700 rounded shadow-lg whitespace-nowrap z-30',
          'opacity-0 transition-opacity duration-100',
          'group-hover:opacity-100 group-focus-within:opacity-100',
        ].join(' ')}
      >
        {label}
      </span>
    </div>
  );
}

// ── Icon button ───────────────────────────────────────────────────────────────

function IconBtn({
  label,
  onClick,
  disabled = false,
  pressed,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  active?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
        disabled={disabled}
        className={[
          'w-7 h-7 flex items-center justify-center rounded text-sm leading-none',
          'transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
          disabled
            ? 'opacity-30 cursor-not-allowed text-gray-500 bg-gray-700'
            : active
              ? 'bg-violet-700 text-white hover:bg-violet-600'
              : 'bg-gray-700 text-gray-200 hover:bg-gray-600 hover:text-white',
        ].join(' ')}
      >
        <span aria-hidden="true">{children}</span>
      </button>
    </Tip>
  );
}

// ── Toolbar ───────────────────────────────────────────────────────────────────

export default function Toolbar(): React.ReactElement {
  const modelStatus = useStore((s) => s.modelStatus);
  const modelProgress = useStore((s) => s.modelProgress);
  const setModelStatus = useStore((s) => s.setModelStatus);
  const setModelProgress = useStore((s) => s.setModelProgress);
  const srMode = useStore((s) => s.srMode);
  const toggleSRMode = useStore((s) => s.toggleSRMode);
  const ttsRate = useStore((s) => s.ttsRate);
  const setTTSRate = useStore((s) => s.setTTSRate);
  const { announce } = useAnnounce();

  const lastBucket = useRef(-1);
  const prevMicRef = useRef<PermState>('unknown');

  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);

  const micPerm = useMicPermission();

  // Poll TTS playback state every 200 ms
  useEffect(() => {
    const id = setInterval(() => {
      setSpeaking(tts.isSpeaking());
      setPaused(tts.isPaused());
    }, 200);
    return () => clearInterval(id);
  }, []);

  // Model load progress — ported from ModelStatus.tsx
  useEffect(() => {
    function onProgress(e: Event) {
      const { progress } = (e as CustomEvent<{ progress: number; text: string }>).detail;
      setModelProgress(progress);
      const bucket = Math.floor(progress * 4);
      if (bucket > lastBucket.current) {
        lastBucket.current = bucket;
        if (progress >= 1) {
          setModelStatus('ready');
          announce('AI model ready. You can now speak or type your command.');
        } else {
          announce(`Loading AI model: ${Math.round(progress * 100)}%`);
        }
      }
    }
    window.addEventListener('llm:progress', onProgress);
    return () => window.removeEventListener('llm:progress', onProgress);
  }, [setModelStatus, setModelProgress, announce]);

  // Announce microphone permission changes (only transitions, not initial state)
  useEffect(() => {
    if (prevMicRef.current === 'unknown') {
      prevMicRef.current = micPerm;
      return;
    }
    if (micPerm === 'granted' && prevMicRef.current !== 'granted') {
      announce('Microphone access granted. Voice input is now available.');
    } else if (micPerm === 'denied' && prevMicRef.current !== 'denied') {
      announce('Microphone access denied. Voice input will not work.');
    }
    prevMicRef.current = micPerm;
  }, [micPerm, announce]);

  // ── Derived state ─────────────────────────────────────────────────────────

  const pct = Math.round(modelProgress * 100);
  const isReady = modelStatus === 'ready';
  const isError = modelStatus === 'error';
  const isLoading = modelStatus === 'loading';

  const modelDotColor: 'green' | 'red' | 'gray' = isReady ? 'green' : isError ? 'red' : 'gray';
  const modelText = isReady
    ? 'Ready · on-device'
    : isError
      ? 'Model error · reload extension'
      : `Loading model… ${pct}%`;
  const modelTextCls = isReady
    ? 'text-green-400'
    : isError
      ? 'text-red-400'
      : 'text-gray-400';

  const micGranted = micPerm === 'granted';
  const micKnown = micPerm !== 'unknown';
  const micDotColor: 'green' | 'amber' | 'red' = micGranted
    ? 'green'
    : micPerm === 'denied'
      ? 'red'
      : 'amber';
  const micText = micGranted ? 'Mic on' : 'Mic off';
  const micTextCls = micGranted
    ? 'text-green-400'
    : micPerm === 'denied'
      ? 'text-red-400'
      : 'text-amber-400';

  // TTS button states
  const isSpeakingActive = speaking && !paused;
  const playLabel = paused ? 'Resume' : 'Play';
  const srLabel = `Screen reader mode: ${srMode ? 'on' : 'off'}`;

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="mx-2 mb-2 rounded-xl border border-gray-700 bg-gray-800">
      {/* ── Row 1: Status line ─────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-700">
        {/* Model status */}
        <div
          className="flex items-center gap-1.5 flex-1 min-w-0"
          aria-live="polite"
          aria-atomic="true"
        >
          <Dot color={modelDotColor} />
          <span className={`text-xs truncate ${modelTextCls}`}>{modelText}</span>
          {isLoading && (
            <div
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Loading AI model: ${pct}%`}
              className="ml-1 w-12 h-1 bg-gray-700 rounded-full overflow-hidden flex-none"
            >
              <div
                className="h-full bg-green-400 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </div>

        {/* Mic status — shown once permission state is known */}
        {micKnown && (
          <div
            className="flex items-center gap-1 flex-none"
            aria-live="polite"
            aria-atomic="true"
          >
            <Dot color={micDotColor} />
            <span className={`text-xs ${micTextCls}`}>{micText}</span>
          </div>
        )}
      </div>

      {/* ── Row 2: Controls ────────────────────────────────────────────────── */}
      <div
        className="flex items-center gap-1.5 px-3 py-2"
        aria-label="Text-to-speech controls"
      >
        {/* Play / Resume */}
        <IconBtn label={playLabel} onClick={() => { if (paused) tts.resume(); }} disabled={!paused}>
          ▶
        </IconBtn>

        {/* Pause */}
        <IconBtn label="Pause" onClick={() => tts.pause()} disabled={!isSpeakingActive}>
          ⏸
        </IconBtn>

        {/* Stop */}
        <IconBtn label="Stop" onClick={() => tts.stop()} disabled={!speaking}>
          ⏹
        </IconBtn>

        <div aria-hidden="true" className="w-px h-4 bg-gray-600 mx-0.5 flex-none" />

        {/* Speech speed */}
        <label className="flex items-center gap-1.5 flex-1 min-w-0">
          <span className="text-[10px] text-gray-400 whitespace-nowrap" aria-hidden="true">
            Speed
          </span>
          <input
            type="range"
            min="0.5"
            max="2.5"
            step="0.1"
            value={ttsRate}
            onChange={(e) => setTTSRate(parseFloat(e.target.value))}
            disabled={srMode}
            aria-label={`Speech speed: ${ttsRate.toFixed(1)} times normal`}
            aria-valuemin={0.5}
            aria-valuemax={2.5}
            aria-valuenow={ttsRate}
            aria-valuetext={`${ttsRate.toFixed(1)} times normal`}
            className="flex-1 accent-violet-500 disabled:opacity-40 min-w-0"
          />
          <span
            className="text-[10px] text-gray-300 w-7 text-right tabular-nums flex-none"
            aria-hidden="true"
          >
            {ttsRate.toFixed(1)}×
          </span>
        </label>

        <div aria-hidden="true" className="w-px h-4 bg-gray-600 mx-0.5 flex-none" />

        {/* SR mode toggle */}
        <IconBtn label={srLabel} onClick={toggleSRMode} pressed={srMode} active={srMode}>
          SR
        </IconBtn>
      </div>
    </div>
  );
}
