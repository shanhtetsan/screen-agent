import type { ToolResult } from '../../shared/types';
import { clickElement, getElementLabel } from './click';

// Temporary diagnostic flag — flip to false once the fill-rejection bug is identified.
const DEBUG = true;

const TEXT_TYPES = new Set([
  'text', 'email', 'number', 'tel', 'password', 'search',
  'url', 'date', 'month', 'week', 'time',
]);

export async function fillElement(el: HTMLElement, value: string): Promise<ToolResult> {
  const isTextInput = el instanceof HTMLInputElement && TEXT_TYPES.has(el.type || 'text');
  const isTextArea = el instanceof HTMLTextAreaElement;
  const isContentEditable = el.isContentEditable;

  if (!isTextInput && !isTextArea && !isContentEditable) {
    if (DEBUG) {
      console.log(
        '[ScreenAgent:fill] REJECT — not a fillable field',
        '\n  tagName:', el.tagName,
        '\n  type:', (el as HTMLInputElement).type,
        '\n  role:', el.getAttribute('role'),
        '\n  contenteditable attr:', el.getAttribute('contenteditable'),
        '\n  isContentEditable:', el.isContentEditable,
        '\n  instanceof HTMLInputElement:', el instanceof HTMLInputElement,
        '\n  instanceof HTMLTextAreaElement:', el instanceof HTMLTextAreaElement,
        '\n  label:', getElementLabel(el),
      );
    }
    return { success: false, message: 'Element is not a fillable text field' };
  }

  // Initialize framework input state before setting value
  await clickElement(el);

  if (isContentEditable) {
    el.innerText = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    // Bypass React/Vue's overridden descriptor with the native prototype setter
    const proto = isTextArea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    // as-cast: TypeScript can't infer set exists; guaranteed by DOM spec
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
    nativeSetter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const finalValue = isContentEditable
    ? el.innerText.trim()
    : (el as HTMLInputElement).value;

  if (!isContentEditable && finalValue !== value) {
    return {
      success: false,
      message: `Field accepted "${finalValue}" instead of "${value}" (may have validation)`,
    };
  }

  return { success: true, message: `Filled "${getElementLabel(el)}" with "${value}"` };
}
