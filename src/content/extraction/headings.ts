import type { Heading } from '../../shared/types';
import { isInsideChrome, getContentRoot, walkAll } from './domTree';

export function getXPath(el: Element): string {
  const parts: string[] = [];
  let current: Element | null = el;
  while (current && current.tagName.toLowerCase() !== 'body') {
    parts.unshift(current.tagName.toLowerCase());
    current = current.parentElement;
  }
  return parts.join('/');
}

export function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').slice(0, 200);
}

export function getCleanText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('.mw-editsection').forEach(n => n.remove());
  return normalizeText((clone as HTMLElement).innerText || clone.textContent || '');
}

// ── Visibility filter ─────────────────────────────────────────────────────────
// A heading that a sighted user cannot see is not a navigation target for BLV users
// either — we don't want voice-navigation matching hidden ARIA pseudo-headings.

export function isHeadingVisible(el: Element): boolean {
  // aria-hidden on element or any ancestor: hidden from assistive technology
  if (el.closest('[aria-hidden="true"]') !== null) return false;

  // Common CSS "visually hidden" class patterns (sr-only, screen-reader-text, etc.)
  if (
    el.closest(
      '.sr-only, .visually-hidden, .screen-reader-only, ' +
      '.screen-reader-text, .a11y-hidden, .offscreen, .wp-reader-text',
    ) !== null
  ) {
    return false;
  }

  // Computed display/visibility (reliable in real Chrome; jsdom handles inline styles)
  const style = getComputedStyle(el as HTMLElement);
  if (style.display === 'none' || style.visibility === 'hidden') return false;

  // Reject bare keyboard-shortcut annotations used as pseudo-headings on some platforms.
  // Real headings never consist solely of "[ctrl-option-h]"-style bracket text.
  const rawText = (el.textContent ?? '').trim();
  if (/^\[[^\]]{1,40}\]$/.test(rawText)) return false;

  return true;
}

let headingCacheRoot: Element | null = null;
let headingCacheUrl: string = '';
let headingCacheValue: Heading[] = [];

// Exported only for test isolation — resets the module-level cache so consecutive
// tests with the same content root and URL see fresh extraction results.
export function _clearHeadingCache(): void {
  headingCacheRoot = null;
  headingCacheUrl = '';
  headingCacheValue = [];
}

// Shared candidate discovery + filtering, used by both extractHeadings() (which
// maps to the serializable Heading shape) and findNearestHeadingText() (which
// needs the live elements themselves to check viewport position). Keeping this
// in one place avoids the two ever silently disagreeing on what counts as a
// content heading.
function collectHeadingElements(): Element[] {
  const root = getContentRoot();
  const seen = new Set<Element>();
  const candidates: Element[] = [];

  // Path 1 (general web): bare h1-h6 inside the content root.
  for (const el of Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'))) {
    if (!seen.has(el)) { seen.add(el); candidates.push(el); }
  }
  // Path 2 (modern MediaWiki): headings wrapped in <div class="mw-heading">,
  // which can sit just outside the parser-output root. Document-scoped so we
  // catch them regardless of where getContentRoot landed. Universal: this is a
  // structural pattern, not per-article logic.
  for (const el of Array.from(
    document.querySelectorAll(
      '.mw-heading h1,.mw-heading h2,.mw-heading h3,.mw-heading h4,.mw-heading h5,.mw-heading h6'
    )
  )) {
    if (!seen.has(el)) { seen.add(el); candidates.push(el); }
  }

  // Path 3 (shadow DOM): querySelectorAll cannot cross shadow boundaries, so we
  // use walkAll() to recursively pierce every open shadow root and collect any
  // heading elements found there. The `seen` set prevents duplicates with Paths
  // 1 and 2 (light DOM headings are already in `seen`).
  const HEADING_TAG_RE = /^h[1-6]$/i;
  for (const el of walkAll(document.body)) {
    if (HEADING_TAG_RE.test(el.tagName) && !seen.has(el)) {
      seen.add(el);
      candidates.push(el);
    }
  }

  return candidates.filter(
    (el) => !isInsideChrome(el) && isHeadingVisible(el) && getCleanText(el),
  );
}

export function extractHeadings(): Heading[] {
  const root = getContentRoot();
  const url = location.href;
  if (root === headingCacheRoot && url === headingCacheUrl) {
    return headingCacheValue;
  }

  const headings: Heading[] = collectHeadingElements().map((el) => ({
    level: parseInt(el.tagName[1], 10),
    text: getCleanText(el),
    xpath: getXPath(el),
    ...(el.id ? { elementId: el.id } : {}),
  }));

  headingCacheRoot = root;
  headingCacheUrl = url;
  headingCacheValue = headings;
  return headings;
}

// "Where am I" support — the heading for the section the user has scrolled
// into, i.e. the last heading whose top edge has crossed above the viewport
// top (with a small allowance for sticky headers). Falls back to the first
// heading on the page if none has been scrolled past yet, and to null if the
// page has no headings at all.
const SCROLLSPY_TOP_OFFSET = 80;

export function findNearestHeadingText(): string | null {
  const elements = collectHeadingElements();
  if (elements.length === 0) return null;

  let nearest: Element | null = null;
  let nearestTop = -Infinity;
  for (const el of elements) {
    const top = el.getBoundingClientRect().top;
    if (top <= SCROLLSPY_TOP_OFFSET && top > nearestTop) {
      nearest = el;
      nearestTop = top;
    }
  }

  return getCleanText(nearest ?? elements[0]);
}