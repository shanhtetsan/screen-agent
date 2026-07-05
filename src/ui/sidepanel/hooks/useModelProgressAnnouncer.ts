import { useEffect, useRef } from 'react';
import { useStore } from '../store';
import { writePolite } from './useAnnounce';
import * as tts from '../tts';

// Extracted from Toolbar so model download/ready announcements keep firing no
// matter which screen is currently showing — model loading can happen at any time.
//
// Cached-load fix: WebLLM's own progress `text` field distinguishes a genuine
// first-time download ("Fetching param cache[...]") from a cached reload
// ("Loading model from cache[...]") — a ground-truth per-event signal, so it's
// used directly instead of a stored "have we downloaded before" flag plus a
// stall-timeout heuristic. This also self-corrects mid-load: if a normally-cached
// model unexpectedly has to re-fetch (e.g. Chrome evicted the cache), later
// events simply start reporting "fetching" again and percent announcements
// resume from that point — no separate stall-detection logic needed.
export function useModelProgressAnnouncer(): void {
  const setModelStatus = useStore((s) => s.setModelStatus);
  const setModelProgress = useStore((s) => s.setModelProgress);
  const setModelLoadShowPercent = useStore((s) => s.setModelLoadShowPercent);
  const srMode = useStore((s) => s.srMode);
  const lastBucket = useRef(-1);

  useEffect(() => {
    function onProgress(e: Event) {
      const { progress, text } = (e as CustomEvent<{ progress: number; text: string }>).detail;
      setModelProgress(progress);

      const isFetching = /fetching/i.test(text);
      setModelLoadShowPercent(isFetching);

      const bucket = Math.floor(progress * 4);
      if (bucket > lastBucket.current) {
        lastBucket.current = bucket;
        if (progress >= 1) {
          setModelStatus('ready');
          writePolite('Screen Agent is ready.');
          if (!srMode) tts.speak('Screen Agent is ready.');
        } else if (lastBucket.current === 0) {
          const startMsg = isFetching
            ? 'Downloading the language model. This may take a few minutes.'
            : 'Loading Screen Agent.';
          writePolite(startMsg);
          if (!srMode) tts.speak(startMsg);
        } else if (isFetching) {
          writePolite(`Model download ${bucket * 25} percent.`);
          if (!srMode) tts.speak(`Model download ${bucket * 25} percent.`);
        }
        // else: cached load past the first bucket — no percent announcements.
      }
    }
    window.addEventListener('llm:progress', onProgress);
    return () => window.removeEventListener('llm:progress', onProgress);
    // srMode is included so a mode toggle mid-download re-subscribes with a fresh
    // closure — otherwise onProgress would keep speaking against a stale SR flag.
  }, [setModelStatus, setModelProgress, setModelLoadShowPercent, srMode]);
}
