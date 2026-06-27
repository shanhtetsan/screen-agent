import { MAX_ELEMENTS } from '../../shared/constants';
import type { IndexedElement } from '../../shared/types';
import { isElementVisible, isInteractiveElement, isTopElement } from './domTree';

// ── Label classification ───────────────────────────────────────────────────────

// Semantic tags whose own DIRECT text content is a meaningful accessible label.
// Deliberately excludes 'div' and 'span' — those pick up all descendant text
// and would mislabel every wrapper as "labeled" via its children.
const SELF_LABELING_TAGS = new Set([
  'a', 'button', 'input', 'select', 'textarea', 'label', 'summary',
]);

// Genuine form controls and navigational links — never removed by dedup or filter.
const FORM_OR_LINK_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea']);

// Returns any EXPLICIT label from attributes only.
// Does NOT fall through to textContent so that unlabeled wrapper divs are never
// considered "labeled" via a child button's text.
function getExplicitLabel(el: Element): string {
  return (
    el.getAttribute('aria-label')?.trim() ||
    el.getAttribute('aria-labelledby')?.trim() ||
    el.getAttribute('placeholder')?.trim() ||
    el.getAttribute('title')?.trim() ||
    ''
  );
}

// Returns text from DIRECT text-node children only — NOT descendant element text.
// Example: <a><button>Home</button></a> — the <a>'s direct text is empty; only
// the <button>'s direct text is "Home". This prevents the outer wrapper from
// appearing self-labeled via its children.
function getDirectText(el: Element): string {
  let text = '';
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += child.textContent ?? '';
    }
  }
  return text.trim();
}

// True if the element carries a usable label entirely on its own — not inherited
// from a child. Elements that fail this test are candidates for dedup removal
// if a more-self-describing element in the set represents the same control.
// Exported for unit tests.
export function isSelfLabeled(el: Element): boolean {
  if (getExplicitLabel(el)) return true;
  const tag = el.tagName.toLowerCase();
  // Semantic interactive tags: own direct text is their label
  if (SELF_LABELING_TAGS.has(tag)) {
    return getDirectText(el).length > 0;
  }
  // Elements with explicit ARIA roles: own direct text serves as label
  if (el.getAttribute('role')) {
    return getDirectText(el).length > 0;
  }
  return false;
}

function isFormOrLink(el: Element): boolean {
  return FORM_OR_LINK_TAGS.has(el.tagName.toLowerCase());
}

// Priority for ranking before the 40-element cap (lower = kept first).
// Exported for unit tests.
export function getElementPriority(el: Element): number {
  if (isSelfLabeled(el)) return 0;          // labeled — always kept first
  if (isFormOrLink(el)) return 1;           // form control / link — important
  if (el.getAttribute('role')) return 2;    // explicit ARIA role — meaningful
  return 3;                                 // unlabeled generic — dropped first
}

// ── Deduplication ─────────────────────────────────────────────────────────────

// Remove unlabeled non-form/link elements dominated by a labeled ancestor or
// labeled descendant in the same element set.
//
// Rule A (labeled child represents the wrapper):
//   Unlabeled wrapper with ANY labeled interactive descendant in the set → remove the wrapper.
//
// Rule B (labeled parent subsumes unlabeled children):
//   Unlabeled child inside a labeled interactive ancestor in the set → remove the child.
//
// Form controls and links always survive — they're the actual targets, not wrappers.
//
// Exported for unit tests.
export function deduplicateElements(elements: Element[]): Element[] {
  const elSet = new Set(elements);

  return elements.filter(el => {
    if (isFormOrLink(el)) return true;   // real controls always survive
    if (isSelfLabeled(el)) return true;  // labeled elements always survive

    // Unlabeled non-form element: check for domination.

    // Rule A: dominated by a labeled ancestor in the set
    for (let anc = el.parentElement; anc; anc = anc.parentElement) {
      if (elSet.has(anc) && isSelfLabeled(anc)) return false;
    }

    // Rule B: dominated by a labeled descendant in the set
    for (const other of elSet) {
      if (other !== el && el.contains(other) && isSelfLabeled(other)) return false;
    }

    return true; // no domination — keep
  });
}

// ── Noise filter ──────────────────────────────────────────────────────────────

// After deduplication, remove any remaining unlabeled elements that still wrap
// other interactive elements in the set and have no ARIA role. These are pure
// structural containers — no user command ever targets them directly.
//
// Exported for unit tests.
export function filterNoise(elements: Element[]): Element[] {
  const elSet = new Set(elements);

  return elements.filter(el => {
    if (isFormOrLink(el)) return true;          // real controls always survive
    if (isSelfLabeled(el)) return true;         // labeled elements always survive
    if (el.getAttribute('role')) return true;   // explicit ARIA role → meaningful

    // Unlabeled, no role: drop if it wraps any other interactive element
    for (const other of elSet) {
      if (other !== el && el.contains(other)) return false; // pure wrapper
    }
    return true;
  });
}

// ── Ranking ───────────────────────────────────────────────────────────────────

// When the filtered list exceeds the cap: keep the highest-priority elements
// first, then restore document order within the kept set so LLM indexes reflect
// document flow. Lowest-priority unlabeled generic wrappers drop first.
//
// Exported for unit tests.
export function rankAndCap(elements: Element[], cap: number): Element[] {
  if (elements.length <= cap) return elements;

  const withMeta = elements.map((el, docIdx) => ({
    el, docIdx, priority: getElementPriority(el),
  }));

  // Primary: priority ascending. Tie-break: document order ascending.
  withMeta.sort((a, b) => a.priority - b.priority || a.docIdx - b.docIdx);

  const kept = withMeta.slice(0, cap);

  // Restore document order within the kept set
  kept.sort((a, b) => a.docIdx - b.docIdx);

  return kept.map(({ el }) => el);
}

// ── DOM collection ────────────────────────────────────────────────────────────

function collectInteractive(root: Node, out: Element[]): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode() as Element | null;
  while (node) {
    if (isElementVisible(node) && isInteractiveElement(node) && isTopElement(node)) {
      out.push(node);
    }
    if (node.shadowRoot) {
      collectInteractive(node.shadowRoot, out);
    }
    node = walker.nextNode() as Element | null;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export function buildElementMap(): Map<number, Element> {
  // 1. Collect ALL interactive elements (no cap yet — we need to see all wrappers)
  const raw: Element[] = [];
  collectInteractive(document.body, raw);

  // 2. Remove unlabeled wrappers dominated by labeled ancestors or descendants
  const deduped = deduplicateElements(raw);

  // 3. Remove remaining unlabeled wrappers that still contain interactive children
  const filtered = filterNoise(deduped);

  // 4. When over cap: drop lowest-priority (unlabeled generics) first
  const final = rankAndCap(filtered, MAX_ELEMENTS);

  // 5. Assign sequential indexes in document (DOM walk) order
  const map = new Map<number, Element>();
  final.forEach((el, i) => map.set(i, el));
  return map;
}

// ── Label resolution for LLM prompts ─────────────────────────────────────────

function resolveAriaLabelledBy(el: Element): string {
  const raw = el.getAttribute('aria-labelledby');
  if (!raw) return '';
  return raw
    .trim()
    .split(/\s+/)
    .map(id => document.getElementById(id)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ');
}

function getElementText(el: Element): string {
  return (
    el.getAttribute('aria-label') ||
    resolveAriaLabelledBy(el) ||
    el.getAttribute('placeholder') ||
    el.getAttribute('title') ||
    el.textContent?.trim().slice(0, 80) ||
    el.getAttribute('name') ||
    el.getAttribute('type') ||
    ''
  );
}

export function mapToIndexedElements(map: Map<number, Element>): IndexedElement[] {
  const result: IndexedElement[] = [];
  for (const [index, el] of map) {
    result.push({
      index,
      tag: el.tagName.toLowerCase(),
      text: getElementText(el),
      role: el.getAttribute('role'),
      type: el.getAttribute('type'),
      ref: el,
    });
  }
  return result;
}
