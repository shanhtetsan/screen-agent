import { MAX_ELEMENTS } from '../../shared/constants';
import type { IndexedElement } from '../../shared/types';
import { isElementVisible, isInteractiveElement, isTopElement, walkAll } from './domTree';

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

// An <img> carries its accessible name in the `alt`/`aria-label` ATTRIBUTE,
// never in a text node — getDirectText() is structurally blind to it. Common
// real-world pattern: an avatar link or icon-only button whose only content
// is an <img alt="...">, e.g. GitHub's repo-avatar links.
function getImageOwnLabel(el: Element): string {
  if (el.tagName.toLowerCase() !== 'img') return '';
  return el.getAttribute('alt')?.trim() || el.getAttribute('aria-label')?.trim() || '';
}

// If `el` is itself a labeled <img>, or wraps exactly one, return that label.
// Mirrors hasSingleWrappedTextSource's "exactly one contributing source" rule
// so multiple images never get silently mashed into one guess.
function getWrappedImageLabel(el: Element): string {
  const own = getImageOwnLabel(el);
  if (own) return own;
  const labeled = Array.from(el.querySelectorAll('img'))
    .map(getImageOwnLabel)
    .filter((label): label is string => label.length > 0);
  return labeled.length === 1 ? labeled[0] : '';
}

// True if `el` has no direct text of its own, but its entire visible label
// comes from exactly one text-bearing descendant — everything else in the
// subtree is purely decorative (icons, empty elements) — e.g. a dropdown
// trigger button like `<button><span class="wrapper"><span>Activities</span>
// <d2l-icon/></span></button>`. This is deliberately narrower than "any
// descendant has text":
//   - If two or more descendants each contribute their own text, that's
//     aggregation of unrelated content (the original wrapper-div problem this
//     function must NOT reopen) — returns false.
//   - If the sole text-bearing descendant is itself a real, independently
//     self-labeling control (a nested <a>/<button>/<input>/etc., or anything
//     with an ARIA role), that control already speaks for itself — treating
//     the wrapper as ALSO self-labeled would just double it up — returns false.
// Exported for unit tests.
export function hasSingleWrappedTextSource(el: Element): boolean {
  const descendants = Array.from(el.querySelectorAll('*'));
  if (descendants.length === 0) return false;

  const textBearing: Element[] = [];
  for (const desc of descendants) {
    // aria-hidden (on itself or an ancestor within this subtree) means a real
    // screen reader ignores this element entirely — it can never be "a real,
    // independently-labelable control" in the sense this function cares
    // about, regardless of what role it happens to carry. A decorative
    // aria-hidden icon (e.g. <svg aria-hidden="true" role="graphics-symbol">)
    // must not disqualify an otherwise-single visible text label.
    if (desc.closest('[aria-hidden="true"]') !== null) continue;
    const tag = desc.tagName.toLowerCase();
    if (FORM_OR_LINK_TAGS.has(tag) || SELF_LABELING_TAGS.has(tag) || desc.getAttribute('role')) {
      return false; // a real, independently-labelable control lives inside — not a plain wrapper
    }
    if (getDirectText(desc).length > 0 || getImageOwnLabel(desc).length > 0) textBearing.push(desc);
  }

  return textBearing.length === 1;
}

// True if the element carries a usable label entirely on its own — not inherited
// from a child. Elements that fail this test are candidates for dedup removal
// if a more-self-describing element in the set represents the same control.
// Exported for unit tests.
export function isSelfLabeled(el: Element): boolean {
  if (getExplicitLabel(el)) return true;
  const tag = el.tagName.toLowerCase();
  // Semantic interactive tags: own direct text, or a single wrapped text
  // source (icon+label composite), is their label
  if (SELF_LABELING_TAGS.has(tag)) {
    return getDirectText(el).length > 0 || hasSingleWrappedTextSource(el);
  }
  // Elements with explicit ARIA roles: same rule
  if (el.getAttribute('role')) {
    return getDirectText(el).length > 0 || hasSingleWrappedTextSource(el);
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

// <nav>/role="navigation" alone misses a lot of real-world top-menu markup.
// Verified against the captured-site fixtures used in the extraction audit:
// bmcc-home's actual top menu is a bare `<ul class="menu">` inside a
// `.widget_nav_menu` wrapper (a WordPress convention — WordPress renders a
// huge share of the pages this extension will ever see) with zero
// `<nav>`/`role="navigation"` anywhere on the page. `.navbar` (Bootstrap and
// its many clones) is the same story. An explicit `aria-label`/`aria-labelledby`
// mentioning "navigation" or "menu" is a direct, low-risk signal — no reason
// to require *both* the label and the semantic tag/role.
// This selector only feeds the reservation floor below, not extraction
// eligibility or filtering — a false positive here just spends a reserved
// slot slightly less usefully, it cannot corrupt output, so a broader/looser
// selector is an acceptable trade.
const NAV_LANDMARK_SELECTOR = [
  'nav',
  '[role="navigation"]',
  '.widget_nav_menu',
  '.navbar',
  '[aria-label*="navigation" i]',
  '[aria-label*="menu" i]',
  '[aria-labelledby*="navigation" i]',
  '[aria-labelledby*="menu" i]',
].join(', ');

function isNavLandmarkElement(el: Element): boolean {
  return el.closest(NAV_LANDMARK_SELECTOR) !== null;
}

// Minimum guaranteed representation for nav content. Global priority-then-
// doc-order ranking alone lets an abundance of same-or-higher-priority noise
// elsewhere on the page (e.g. a dashboard's self-labeled per-card "Dismiss"
// buttons) fill the entire cap before the ranking ever reaches later-priority
// top-nav items like a dropdown-trigger button — even though the nav sits
// earlier in the document. This is a deliberate value judgment (see
// "rankAndCap — nav landmark floor" tests): nav structurally matters enough
// to survive even when it's objectively worse-labeled than the noise
// crowding it out, so the floor tops nav up by evicting the worst-ranked
// non-nav members even when that's a downgrade by pure priority — that's the
// point.
//
// Capped at half the overall budget so nav can't force everything else to
// zero.
const NAV_FLOOR = 15;

// The reverse failure mode is just as real: a page whose entire chrome is one
// big <nav aria-label="Sidebar"> (e.g. Notion's workspace sidebar, where 221
// of 224 raw candidates in the audited fixture are inside that one <nav>)
// makes nav the overwhelming majority of raw candidates, so it also
// dominates whatever's left of the cap after its own floor is filled,
// leaving near-zero room for actual page content.
//
// Unlike the nav floor above, this is NOT applied by unconditionally
// evicting nav's "worst" member — doc position within a large same-priority
// nav group is not a reliable proxy for importance on a real page (verified
// against Brightspace's toolbar: its later trigger buttons — "BMCC
// Resources", "Brightspace Help" — sit at the tail of a big same-tier nav
// group purely because many dropdown items are enumerated before them, not
// because they matter less; an unconditional evict-the-latest-doc-position
// rule was tried and it removed exactly those two real trigger buttons).
// There is no way to define "safe to evict" using the same (priority,
// docIdx) ranking that built `kept` in the first place — anything NOT in the
// natural top-`cap` is, by construction, ranked worse than everything that
// IS, by that same ranking, so any topUp is definitionally a "downgrade" by
// it. The only way to make this safe is a different, coarser signal: only
// step in when nav's share of the ENTIRE raw candidate pool (not just the
// capped slice) is so extreme that the page is basically all chrome — a
// clearly abnormal situation distinct from "a toolbar with a lot of
// dropdown items," where forcing some non-nav representation is worth the
// same trade-off the nav floor already makes.
const CONTENT_FLOOR = 15;
const NAV_DOMINANCE_THRESHOLD = 0.95;

interface RankedElement { el: Element; docIdx: number; priority: number }

function byPriorityThenDocOrder(a: RankedElement, b: RankedElement): number {
  return a.priority - b.priority || a.docIdx - b.docIdx;
}

// Tops `kept` up to `floor` members matching `isTarget`, evicting the
// worst-ranked non-matching members already in `kept` to make room — even if
// that means trading a better-priority-tier item for a worse one. No-op if
// `kept` already meets the floor naturally. Mutates nothing; returns the new
// kept list.
function topUpToFloor(
  kept: RankedElement[],
  allSorted: RankedElement[],
  floor: number,
  isTarget: (el: Element) => boolean,
): RankedElement[] {
  const keptSet = new Set(kept.map(m => m.el));
  const currentCount = kept.filter(m => isTarget(m.el)).length;
  if (currentCount >= floor) return kept;

  const needed = floor - currentCount;
  const candidates = allSorted.filter(m => isTarget(m.el) && !keptSet.has(m.el)).slice(0, needed);
  if (candidates.length === 0) return kept;

  const worstFirst = [...kept]
    .filter(m => !isTarget(m.el))
    .sort((a, b) => byPriorityThenDocOrder(b, a));
  const evictSet = new Set(worstFirst.slice(0, candidates.length).map(m => m.el));

  return [...kept.filter(m => !evictSet.has(m.el)), ...candidates];
}

// When the filtered list exceeds the cap: rank everything by priority then
// document order, take the top `cap`, then top up nav to its floor (see
// above) if priority ranking alone left it under-represented. If nav
// dominates the ENTIRE raw candidate pool (not just the capped slice) above
// NAV_DOMINANCE_THRESHOLD, also top up non-nav content to its floor — see
// CONTENT_FLOOR above for why this is gated so narrowly rather than applying
// unconditionally like the nav floor. Finally restore document order within
// the kept set so LLM indexes reflect document flow.
//
// Exported for unit tests.
export function rankAndCap(elements: Element[], cap: number): Element[] {
  if (elements.length <= cap) return elements;

  const withMeta: RankedElement[] = elements.map((el, docIdx) => ({
    el, docIdx, priority: getElementPriority(el),
  }));

  const navFloor = Math.min(NAV_FLOOR, Math.floor(cap / 2));
  const contentFloor = Math.min(CONTENT_FLOOR, Math.floor(cap / 2));

  const allSorted = [...withMeta].sort(byPriorityThenDocOrder);
  let kept = allSorted.slice(0, cap);

  kept = topUpToFloor(kept, allSorted, navFloor, el => isNavLandmarkElement(el));

  const navShareOfAll = withMeta.filter(m => isNavLandmarkElement(m.el)).length / withMeta.length;
  if (navShareOfAll >= NAV_DOMINANCE_THRESHOLD) {
    kept = topUpToFloor(kept, allSorted, contentFloor, el => !isNavLandmarkElement(el));
  }

  // Restore document order within the kept set
  kept.sort((a, b) => a.docIdx - b.docIdx);

  return kept.map(({ el }) => el);
}

// ── DOM collection ────────────────────────────────────────────────────────────

function collectInteractive(root: Node, out: Element[]): void {
  for (const node of walkAll(root)) {
    if (isElementVisible(node) && isInteractiveElement(node) && isTopElement(node)) {
      out.push(node);
    }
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
    // Image-only controls (avatar links, icon-only <img> buttons) carry their
    // name in a descendant <img>'s alt/aria-label — not in textContent.
    getWrappedImageLabel(el) ||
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
