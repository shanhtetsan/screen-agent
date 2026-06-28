import { useState, useRef, useCallback } from 'react';

// SpeechRecognition is not in the TypeScript DOM lib as a global declare var (only the event
// types are). Define the minimal interface needed and access via webkit-prefixed window property.
interface SpeechRec extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface SpeechRecCtor {
  new(): SpeechRec;
}

function makeSpeechRec(): SpeechRec | null {
  const w = window as Window & {
    webkitSpeechRecognition?: SpeechRecCtor;
    SpeechRecognition?: SpeechRecCtor;
  };
  const Ctor = w.webkitSpeechRecognition ?? w.SpeechRecognition;
  return Ctor ? new Ctor() : null;
}

export function useVoice() {
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<SpeechRec | null>(null);

  const startListening = useCallback(() => {
    const rec = makeSpeechRec();
    if (!rec) {
      setError('Speech recognition is not available in this browser.');
      return;
    }

    rec.continuous = false;
    rec.interimResults = false;
    rec.lang = 'en-US';

    rec.onresult = (event: SpeechRecognitionEvent) => {
      const text = event.results.item(0).item(0).transcript.trim();
      setTranscript(text);
      setIsListening(false);
    };

    rec.onerror = (event: SpeechRecognitionErrorEvent) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Microphone access needed. Allow microphone permission to use voice input.');
      } else {
        setError(`Speech error: ${event.error}`);
      }
      setIsListening(false);
    };

    rec.onend = () => setIsListening(false);

    recRef.current = rec;
    rec.start();
    setIsListening(true);
    setError(null);
  }, []);

  const stopListening = useCallback(() => {
    recRef.current?.stop();
    setIsListening(false);
  }, []);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  return { isListening, startListening, stopListening, toggleListening, transcript, error };
}
