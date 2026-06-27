import type { ToolResult } from '../../shared/types';
import { waitMs } from './click';

export async function scrollPage(down: boolean, pixels: number): Promise<ToolResult> {
  // Default to ~80% viewport height when the model gives 0 or omits pixels.
  // A 0px scroll is a no-op that otherwise loops forever reporting success.
  const amount = (!pixels || pixels <= 0) ? Math.round(window.innerHeight * 0.8) : pixels;

  const before = window.scrollY;
  window.scrollBy({ top: down ? amount : -amount, behavior: 'smooth' });
  await waitMs(300);
  const after = window.scrollY;

  // If the page didn't actually move (already at top/bottom), report failure
  // so the loop stops instead of scrolling 0px to the step cap.
  if (Math.abs(after - before) < 2) {
    return {
      success: false,
      message: down ? 'Already at the bottom of the page' : 'Already at the top of the page',
    };
  }
  return { success: true, message: `Scrolled ${down ? 'down' : 'up'}` };
}