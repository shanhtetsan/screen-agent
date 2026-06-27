import type { ToolResult } from '../../shared/types';
import { fillElement } from './fill';
import { waitMs } from './click';

export async function searchAndSubmit(el: HTMLElement, query: string): Promise<ToolResult> {
  const fillResult = await fillElement(el, query);
  if (!fillResult.success) return fillResult;

  const form = el.closest('form');
  if (form) {
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.submit();
    }
  } else {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true,
      }),
    );
    el.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true,
      }),
    );
  }

  await waitMs(300);
  return { success: true, message: `Searching for "${query}"` };
}
