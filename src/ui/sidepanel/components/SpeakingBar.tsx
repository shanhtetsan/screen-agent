import React, { useEffect, useState } from 'react';
import * as tts from '../tts';

// Transient bar — exists in the DOM only while there is speech to control, so
// it costs zero tab stops when idle (unlike the old permanent Toolbar controls
// it replaces). Visible while actively speaking OR paused; disappears the
// instant speech ends naturally.
export default function SpeakingBar(): React.ReactElement | null {
  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const id = setInterval(() => {
      setSpeaking(tts.isSpeaking());
      setPaused(tts.isPaused());
    }, 200);
    return () => clearInterval(id);
  }, []);

  if (!speaking && !paused) return null;

  // Alt+Shift+P was never actually bound — Chrome's 4-suggested-key limit was
  // already used by the other four commands, so it silently registered as
  // "Not set" in chrome://extensions/shortcuts. Voice control now covers this
  // ("Screen Agent pause" / "Screen Agent continue"), so the hint points there
  // instead of advertising a shortcut nobody has bound. The command itself
  // stays registered in manifest.json (without a suggested_key) so power users
  // can still bind it manually.
  const label = paused ? 'Resume speech' : 'Pause speech';
  const voiceHint = paused ? `Say "Screen Agent continue"` : `Say "Screen Agent pause"`;

  function handleToggle() {
    if (paused) tts.resume();
    else tts.pause();
  }

  return (
    <div className="mx-3 mb-2 flex items-center gap-2.5 px-3 py-2 rounded-xl border border-gray-700 bg-gray-800 flex-none">
      <span aria-hidden="true" className="flex items-end gap-0.5 flex-none h-3">
        <span className={`w-1 h-full rounded-full bg-green-400 ${paused ? '' : 'animate-bounce'}`} />
        <span
          className={`w-1 h-full rounded-full bg-green-400 ${paused ? '' : 'animate-bounce'}`}
          style={{ animationDelay: '120ms' }}
        />
        <span
          className={`w-1 h-full rounded-full bg-green-400 ${paused ? '' : 'animate-bounce'}`}
          style={{ animationDelay: '240ms' }}
        />
      </span>
      <span className="text-sm text-gray-300 flex-1">{paused ? 'Paused' : 'Speaking…'}</span>
      <button
        type="button"
        onClick={handleToggle}
        aria-label={`${label} (or say "Screen Agent ${paused ? 'continue' : 'pause'}")`}
        className={[
          'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium flex-none',
          'bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
        ].join(' ')}
      >
        {paused ? 'Resume' : 'Pause'}
        <span
          aria-hidden="true"
          className="px-1 py-0.5 rounded bg-gray-900 border border-gray-600 text-[10px] text-gray-400 whitespace-nowrap"
        >
          {voiceHint}
        </span>
      </button>
    </div>
  );
}
