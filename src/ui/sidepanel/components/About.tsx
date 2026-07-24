import React from 'react';
import Logo from './Logo';

const VERSION = '0.1';

export default function About(): React.ReactElement {
  return (
    <section
      aria-label="About Screen Agent"
      className="flex flex-col gap-5 px-3 py-4 overflow-y-auto flex-1 min-h-0"
    >
      <div className="flex items-center gap-3">
        <Logo size={36} />
        <div className="flex flex-col">
          <span className="text-base font-semibold text-gray-100">Screen Agent</span>
          <span className="text-sm text-gray-400">Version {VERSION} · research build</span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-base font-medium text-gray-100">Privacy</h2>
        <p className="text-sm text-gray-400 leading-snug">
          Typed input, what appears on your screen, and how Screen Agent decides what to do
          are all processed on-device using a local language model — none of that is ever
          sent to a cloud server. Voice input is the one exception: it's transcribed using
          your browser's built-in speech recognition service, which sends the audio
          off-device for that transcription step only. Once transcribed, the resulting text
          is handled on-device the same as if you had typed it.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-base font-medium text-gray-100">Credits</h2>
        <p className="text-sm text-gray-400 leading-snug">
          Built as an accessibility research project to make the web easier to navigate by
          voice for blind and low-vision users.
        </p>
      </div>
    </section>
  );
}
