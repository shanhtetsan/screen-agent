import React, { useEffect, useRef } from 'react';
import { useStore } from '../store';
import { useAnnounce } from '../hooks/useAnnounce';

export default function ModelStatus(): React.ReactElement | null {
  const modelStatus = useStore((s) => s.modelStatus);
  const modelProgress = useStore((s) => s.modelProgress);
  const setModelStatus = useStore((s) => s.setModelStatus);
  const setModelProgress = useStore((s) => s.setModelProgress);
  const { announce } = useAnnounce();
  // Track last announced progress bucket (0–4) to avoid flooding screen readers
  const lastBucket = useRef(-1);

  useEffect(() => {
    function handler(e: Event) {
      const { progress } = (e as CustomEvent<{ progress: number; text: string }>).detail;
      setModelProgress(progress);

      const bucket = Math.floor(progress * 4); // 0=0%, 1=25%, 2=50%, 3=75%, 4=100%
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

    window.addEventListener('llm:progress', handler);
    return () => window.removeEventListener('llm:progress', handler);
  }, [setModelStatus, setModelProgress, announce]);

  if (modelStatus === 'ready') return null;

  if (modelStatus === 'error') {
    return (
      <div
        role="alert"
        className="flex items-center gap-2 px-4 py-2 bg-red-900 text-red-200 text-sm"
      >
        <span aria-hidden="true">⚠</span>
        AI model failed to load. Please reload the extension.
      </div>
    );
  }

  const pct = Math.round(modelProgress * 100);

  return (
    <div
      role="status"
      aria-label={`Loading AI model: ${pct}%`}
      className="flex flex-col gap-1 px-4 py-2 bg-gray-800 border-b border-gray-700"
    >
      <span className="text-xs text-gray-400">Loading AI model… {pct}%</span>
      <div className="w-full h-1 bg-gray-700 rounded-full overflow-hidden">
        <div
          className="h-full bg-green-400 transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
