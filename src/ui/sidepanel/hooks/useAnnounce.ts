import { useCallback } from 'react';
import { useStore } from '../store';

// Writes to the #announce-region (polite) for status messages.
// In SR mode, status messages are silenced — the screen reader is already
// narrating; we don't want "Thinking…" cluttering the SR announcement stream.
// Only final answers are delivered (see useLoop → writeAssertive).
export function useAnnounce() {
  const srMode = useStore((s) => s.srMode);

  const announce = useCallback(
    (text: string) => {
      if (srMode) return; // SR mode: status messages suppressed
      const region = document.getElementById('announce-region');
      if (!region) return;
      // Double-RAF ensures re-announcement of identical text across browsers
      region.textContent = '';
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          region.textContent = text;
        });
      });
    },
    [srMode],
  );

  return { announce };
}

// Writes to the #assertive-region (assertive) — used in SR mode for actual answers.
// Called directly (not as a hook) from useLoop after message delivery.
export function writeAssertive(text: string): void {
  const region = document.getElementById('assertive-region');
  if (!region) return;
  // Clear first so identical consecutive messages still trigger the announcement
  region.textContent = '';
  setTimeout(() => { region.textContent = text; }, 50);
}
