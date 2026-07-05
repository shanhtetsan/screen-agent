import { useCallback } from 'react';
import { useStore } from '../store';

// Writes to the #announce-region (polite) for loop-internal status chatter.
// Suppressed in SR mode — the screen reader is already narrating focus/state,
// and repeating "Thinking…" / "Reading the page…" clutters the SR stream.
// For lifecycle events that SR users MUST hear, use writePolite() instead.
export function useAnnounce() {
  const srMode = useStore((s) => s.srMode);

  const announce = useCallback(
    (text: string) => {
      if (srMode) return; // SR mode: chatty status suppressed
      const region = document.getElementById('announce-region');
      if (!region) return;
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

// Unconditional polite announcement — always reaches the SR regardless of SR mode.
// Use for lifecycle events (model load, task start, step outcomes, completion).
// Clears then writes so identical consecutive messages retrigger the live region.
export function writePolite(text: string): void {
  console.log('[SA:announce] writePolite called:', text, 'at', Date.now());
  const region = document.getElementById('announce-region');
  console.log('[SA:announce] region found:', region, 'outerHTML:', region?.outerHTML);
  if (!region) return;
  region.textContent = '';
  setTimeout(() => {
    console.log('[SA:announce] setTimeout fired, setting text:', text, 'at', Date.now());
    region.textContent = text;
    console.log('[SA:announce] region textContent after set:', region.textContent);
  }, 50);
}

// Writes to the #assertive-region (assertive) — used for answers and errors.
// Assertive preempts whatever the SR is currently reading, so use sparingly.
export function writeAssertive(text: string): void {
  const region = document.getElementById('assertive-region');
  if (!region) return;
  region.textContent = '';
  setTimeout(() => { region.textContent = text; }, 50);
}
