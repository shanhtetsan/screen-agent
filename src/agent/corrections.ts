import type { IndexedElement, AgentStep } from '../shared/types';
import type { AgentAction } from './tools';

// Mirror of fill.ts TEXT_TYPES — used on the serialized (no-DOM-ref) element list
// so that prompts.ts and loop.ts can identify fillable fields without a live DOM.
export const TEXT_FILL_TYPES = new Set([
  'text', 'email', 'number', 'tel', 'password', 'search',
  'url', 'date', 'month', 'week', 'time',
]);

// ARIA roles that indicate a text-accepting field.
export const FILL_ROLES = new Set(['searchbox', 'textbox', 'combobox']);

// Serialized element shape — ref is stripped before Chrome message transport.
export type SerializedElement = Pick<IndexedElement, 'index' | 'tag' | 'text' | 'type' | 'role'>;

/**
 * Returns true if the element's serialized metadata indicates it accepts typed
 * text. Mirrors the runtime check in fill.ts but operates on the Chrome-message
 * snapshot (no DOM ref). Exported for unit tests and for prompts.ts annotation.
 *
 * Covered cases:
 *   <textarea>                          — always fillable
 *   <input type="text|search|email|…">  — fillable by type membership
 *   <input> (no type attr → null)       — defaults to "text" → fillable
 *   role="searchbox|textbox|combobox"   — fillable by ARIA role
 */
export function isFillableByMetadata(el: SerializedElement): boolean {
  if (el.tag === 'textarea') return true;
  // getAttribute('type') returns null when the attribute is absent; null ?? 'text'
  // mirrors the DOM default (HTMLInputElement.type === 'text' when unset).
  if (el.tag === 'input') return TEXT_FILL_TYPES.has(el.type ?? 'text');
  if (el.role !== null && FILL_ROLES.has(el.role)) return true;
  return false;
}

/**
 * Scans the serialized element list for the best unambiguous fillable candidate.
 * Conservative: only returns a result when there is either:
 *   (a) exactly one fillable field whose label matches "search" or "query", or
 *   (b) exactly one fillable field in total.
 * Returns null when the choice is ambiguous, to avoid mis-targeting.
 * Exported for unit tests.
 */
export function findFillableCandidate(elements: SerializedElement[]): number | null {
  const fillable = elements.filter(isFillableByMetadata);
  if (fillable.length === 0) return null;

  // Prefer a field whose visible label hints at "search"
  const searchHint = fillable.find(el => /search|query/i.test(el.text));
  if (searchHint) return searchHint.index;

  // Only auto-correct when there is exactly one option (unambiguous)
  if (fillable.length === 1) return fillable[0].index;

  return null;
}

export interface FillableField {
  index: number;
  label: string;
  isPassword: boolean;
}

/**
 * Returns every fillable field on the page as {index, label, isPassword}.
 * Used by loop.ts to offer guided form filling after repeated fill failures —
 * built on the same isFillableByMetadata check as findFillableCandidate so the
 * two never disagree about what counts as a fillable field.
 */
export function getFillableFields(elements: SerializedElement[]): FillableField[] {
  return elements
    .filter(isFillableByMetadata)
    .map((el) => ({ index: el.index, label: el.text, isPassword: el.type === 'password' }));
}

/**
 * Returns true when the model has emitted the exact same failed action again,
 * indicating it is looping without new information. Only fires when:
 *   - there is a previous step
 *   - that step failed
 *   - the same tool was called with the same index
 * Exported for unit tests.
 */
export function isIdenticalRepeat(
  lastStep: AgentStep | undefined,
  action: AgentAction,
): boolean {
  if (!lastStep || lastStep.result.success) return false;
  if (lastStep.tool !== action.tool) return false;

  // Extract index from both sides — only index-bearing tools can repeat identically
  let currentIndex: number | undefined;
  if (action.tool === 'click_element') currentIndex = action.params.index;
  else if (action.tool === 'input_text') currentIndex = action.params.index;
  else if (action.tool === 'search') currentIndex = action.params.index;

  if (currentIndex === undefined) return false;

  const lastIndex = typeof lastStep.params.index === 'number' ? lastStep.params.index : undefined;
  if (lastIndex === undefined) return false;

  return lastIndex === currentIndex;
}

/**
 * Returns true when the model clicks the same labeled element twice in a row
 * (A→A), regardless of whether the first click succeeded.
 *
 * Key differences from isIdenticalRepeat:
 *   - Label-based: catches repeats even when re-extraction renumbers indices.
 *   - Success-agnostic: fires even when the previous click succeeded (opening a
 *     dropdown is a success, but immediately re-clicking the same entry is not progress).
 *   - Click-only: search/input_text repetition is valid (e.g. scroll then search again).
 *   - A→A only: A→B→A (oscillation) is intentionally NOT checked. Wizard-style
 *     flows legitimately repeat the same button label in different contexts (e.g.
 *     "Next" after email → input_text → "Next" after password). Blocking those
 *     would produce false failures during login or multi-step forms.
 *
 * Requires loop.ts to store `_clickLabel` in params when pushing click_element steps.
 * Exported for unit tests.
 */
export function isUnproductiveRepeat(
  history: AgentStep[],
  action: AgentAction,
  elements: SerializedElement[],
): boolean {
  if (action.tool !== 'click_element') return false;

  const currentIdx = action.params.index as number | undefined;
  if (currentIdx === undefined) return false;

  // Resolve the label of the element the model is about to click.
  const currentLabel = elements.find(e => e.index === currentIdx)?.text?.trim().toLowerCase() ?? '';
  if (!currentLabel) return false;

  // Only check: same label as the immediately preceding click (A→A).
  // Two consecutive clicks on the same labeled element are never productive.
  const last = history[history.length - 1];
  if (last?.tool === 'click_element') {
    const lastLabel = String(last.params._clickLabel ?? '').trim().toLowerCase();
    if (lastLabel && lastLabel === currentLabel) return true;
  }

  return false;
}
