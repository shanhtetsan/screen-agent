import type { ToolResult } from '../../shared/types';

export function waitMs(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function getElementLabel(el: HTMLElement): string {
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) return ariaLabel;

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .trim()
      .split(/\s+/)
      .map(id => document.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    if (text) return text;
  }

  return (
    el.getAttribute('placeholder') ||
    el.getAttribute('title') ||
    el.textContent?.trim().slice(0, 80) ||
    el.getAttribute('name') ||
    el.getAttribute('type') ||
    el.tagName.toLowerCase()
  );
}

export async function clickElement(el: HTMLElement): Promise<ToolResult> {
  // as-cast: disabled property exists on form elements, not all HTMLElements
  if (el.hasAttribute('disabled') || (el as HTMLInputElement).disabled === true) {
    return { success: false, message: `"${getElementLabel(el)}" is currently disabled` };
  }

  el.scrollIntoView({ behavior: 'auto', block: 'center' });
  await waitMs(100);

  el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  el.focus();
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));

  await waitMs(200);

  return { success: true, message: `Clicked "${getElementLabel(el)}"` };
}
