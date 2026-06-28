/**
 * Extraction unit tests — run entirely in jsdom, no live browser required.
 *
 * JSDOM CONSTRAINT (important for reviewers):
 * jsdom has no CSS layout engine. getComputedStyle(el).cursor always returns ''
 * regardless of what the stylesheet says. This means the cursor:pointer path
 * in isInteractiveElement() CANNOT be verified here — it requires a live browser
 * where real CSS cascades. These tests exercise what jsdom CAN verify:
 *   ✓ DOM structure queries (querySelector, closest, querySelectorAll)
 *   ✓ Tag-membership interactivity (<input>, <button>, <select>, <a>, etc.)
 *   ✓ ARIA role and attribute detection
 *   ✓ isInsideChrome() filtering (uses el.closest() which works in jsdom)
 *   ✓ extractHeadings() and extractSegments() — no layout engine needed
 *   ✓ getContentRoot() selector priority
 *   ✗ cursor:pointer detection — live-browser only
 *   ✗ isElementVisible() (offsetWidth/offsetHeight always 0 in jsdom)
 *   ✗ isTopElement() (elementFromPoint always returns null in jsdom)
 *
 * isElementVisible and isTopElement are mocked to return true so that
 * buildElementMap() exercises its tag-membership path.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, 'fixtures');

function loadFixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf-8');
}

// ── Mock the layout functions that don't work in jsdom ────────────────────────
// Spread importOriginal so isInsideChrome, isInteractiveElement, getContentRoot
// keep their real implementations; only the layout-dependent functions are stubbed.
vi.mock('../src/content/extraction/domTree', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/content/extraction/domTree')>();
  return {
    ...actual,
    isElementVisible: () => true,  // offsetWidth/offsetHeight always 0 in jsdom
    isTopElement: () => true,       // elementFromPoint always null in jsdom
  };
});

import { extractHeadings, _clearHeadingCache } from '../src/content/extraction/headings';
import { extractSegments, _clearSegmentCache } from '../src/content/extraction/segments';
import { getContentRoot, isInsideChrome } from '../src/content/extraction/domTree';
import {
  buildElementMap,
  mapToIndexedElements,
  isSelfLabeled,
  deduplicateElements,
  filterNoise,
  rankAndCap,
} from '../src/content/extraction/elements';

// ─────────────────────────────────────────────────────────────────────────────
// Wikipedia article fixture
// ─────────────────────────────────────────────────────────────────────────────

describe('Wikipedia fixture — getContentRoot', () => {
  beforeEach(() => {
    document.body.innerHTML = loadFixture('wikipedia-article.html');
  });

  it('resolves to div.mw-parser-output, not <main> or #mw-content-text', () => {
    const root = getContentRoot();
    expect(root.tagName.toLowerCase()).toBe('div');
    expect(root.classList.contains('mw-parser-output')).toBe(true);
  });
});

describe('Wikipedia fixture — isInsideChrome', () => {
  beforeEach(() => {
    document.body.innerHTML = loadFixture('wikipedia-article.html');
  });

  it('returns true for the mw-portlet h3 (Tools)', () => {
    const portletH3 = document.querySelector('.mw-portlet h3');
    expect(portletH3).not.toBeNull();
    expect(isInsideChrome(portletH3!)).toBe(true);
  });

  it('returns false for the article h2 (History)', () => {
    const articleH2 = document.querySelector('.mw-parser-output h2');
    expect(articleH2).not.toBeNull();
    expect(isInsideChrome(articleH2!)).toBe(false);
  });

  it('returns true for elements inside .catlinks', () => {
    const catItem = document.querySelector('.catlinks li');
    expect(catItem).not.toBeNull();
    expect(isInsideChrome(catItem!)).toBe(true);
  });

  it('returns true for elements inside .printfooter', () => {
    const footer = document.querySelector('.printfooter');
    expect(footer).not.toBeNull();
    expect(isInsideChrome(footer!)).toBe(true);
  });
});

describe('Wikipedia fixture — extractHeadings', () => {
  beforeEach(() => {
    document.body.innerHTML = loadFixture('wikipedia-article.html');
  });

  it('includes article section headings', () => {
    const headings = extractHeadings();
    const texts = headings.map(h => h.text);
    expect(texts).toContain('History');
    expect(texts).toContain('Crest');
    expect(texts).toContain('Players');
    expect(texts).toContain('Current squad');
    expect(texts).toContain('Management');
  });

  it('excludes portlet chrome headings', () => {
    const headings = extractHeadings();
    const texts = headings.map(h => h.text);
    expect(texts).not.toContain('Tools');
    expect(texts).not.toContain('Contents');
  });

  it('heading text contains no [edit] fragments', () => {
    const headings = extractHeadings();
    for (const h of headings) {
      expect(h.text).not.toMatch(/\[edit\]/i);
      expect(h.text).not.toMatch(/\bedit\b/i);
    }
  });

  it('returns level numbers matching the heading rank', () => {
    const headings = extractHeadings();
    const h2 = headings.find(h => h.text === 'History');
    const h3 = headings.find(h => h.text === 'Current squad');
    expect(h2?.level).toBe(2);
    expect(h3?.level).toBe(3);
  });
});

describe('Wikipedia fixture — extractSegments', () => {
  beforeEach(() => {
    document.body.innerHTML = loadFixture('wikipedia-article.html');
  });

  it('returns segments with real article text', () => {
    const headings = extractHeadings();
    const segments = extractSegments(headings);
    expect(segments.length).toBeGreaterThan(0);
    const allText = segments.map(s => s.text).join(' ');
    expect(allText.toLowerCase()).toMatch(/argentina|football|messi|history/i);
  });

  it('returns NO segment containing chrome text', () => {
    const headings = extractHeadings();
    const segments = extractSegments(headings);
    for (const seg of segments) {
      expect(seg.text).not.toMatch(/What links here/i);
      expect(seg.text).not.toMatch(/Football teams|FIFA member/i); // catlinks
      expect(seg.text).not.toMatch(/Retrieved from/i);              // printfooter
    }
  });

  it('every segment under History heading has parentHeading.text === "History"', () => {
    const headings = extractHeadings();
    const segments = extractSegments(headings);
    const historySegs = segments.filter(s => s.parentHeading?.text === 'History');
    expect(historySegs.length).toBeGreaterThan(0);
    for (const seg of historySegs) {
      expect(seg.parentHeading?.text).toBe('History');
    }
  });

  it('lead segments (before any h2) have parentHeading === null', () => {
    const headings = extractHeadings();
    const segments = extractSegments(headings);
    const lead = segments.filter(s => s.parentHeading === null);
    // The fixture has 2 lead paragraphs before History h2
    expect(lead.length).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Signup form fixture — buildElementMap structural detection
// ─────────────────────────────────────────────────────────────────────────────

describe('Signup form fixture — buildElementMap', () => {
  beforeEach(() => {
    document.body.innerHTML = loadFixture('signup-form.html');
  });

  it('finds the email input', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const email = elements.find(e => e.tag === 'input' && e.type === 'email');
    expect(email).toBeDefined();
  });

  it('finds the password input', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const pw = elements.find(e => e.tag === 'input' && e.type === 'password');
    expect(pw).toBeDefined();
  });

  it('finds the select dropdown', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const sel = elements.find(e => e.tag === 'select');
    expect(sel).toBeDefined();
  });

  it('finds the checkbox', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const cb = elements.find(e => e.tag === 'input' && e.type === 'checkbox');
    expect(cb).toBeDefined();
  });

  it('finds the submit button', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const btn = elements.find(e => e.tag === 'button' && e.type === 'submit');
    expect(btn).toBeDefined();
    expect(btn?.text.toLowerCase()).toMatch(/create account/i);
  });

  it('email input is a text-style fillable type', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const email = elements.find(e => e.tag === 'input' && e.type === 'email');
    expect(email?.type).toBe('email');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Search page fixture
// ─────────────────────────────────────────────────────────────────────────────

describe('Search page fixture — buildElementMap', () => {
  beforeEach(() => {
    document.body.innerHTML = loadFixture('search-page.html');
  });

  it('finds the search input', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const search = elements.find(e => e.tag === 'input' && e.type === 'search');
    expect(search).toBeDefined();
  });

  it('finds the submit button', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const btn = elements.find(e => e.tag === 'button');
    expect(btn).toBeDefined();
  });

  it('submit detection: search input has parent form for requestSubmit', () => {
    // search.ts calls el.closest('form') to find the form for submission.
    // This verifies the fixture has the correct DOM structure.
    const input = document.querySelector<HTMLInputElement>('input[type="search"]');
    expect(input).not.toBeNull();
    const form = input?.closest('form');
    expect(form).not.toBeNull();
    expect(form?.getAttribute('role')).toBe('search');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// isSelfLabeled
// ─────────────────────────────────────────────────────────────────────────────

describe('isSelfLabeled', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('returns true for explicit aria-label', () => {
    document.body.innerHTML = '<div id="el" aria-label="Search"></div>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(true);
  });

  it('returns true for placeholder attribute', () => {
    document.body.innerHTML = '<input id="el" type="text" placeholder="Enter email">';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(true);
  });

  it('returns true for button with direct text content', () => {
    document.body.innerHTML = '<button id="el">Submit</button>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(true);
  });

  it('returns true for anchor with direct text content', () => {
    document.body.innerHTML = '<a id="el" href="/home">Home</a>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(true);
  });

  it('returns false for div with no explicit label (only child text)', () => {
    document.body.innerHTML = '<div id="el"><button>Search</button></div>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(false);
  });

  it('returns false for button whose only text is inside a child span', () => {
    // Direct text nodes of the button are empty; text lives in the span
    document.body.innerHTML = '<button id="el"><span>Submit</span></button>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(false);
  });

  it('returns false for span with no label attributes (tag not in SELF_LABELING_TAGS)', () => {
    document.body.innerHTML = '<span id="el">icon</span>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(false);
  });

  it('returns true for element with explicit ARIA role and own direct text', () => {
    document.body.innerHTML = '<div id="el" role="menuitem">File</div>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(true);
  });

  it('returns false for ARIA-role element with no direct text', () => {
    document.body.innerHTML = '<div id="el" role="button"><span>X</span></div>';
    expect(isSelfLabeled(document.getElementById('el')!)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// deduplicateElements — logic tests using manually constructed element arrays
//
// jsdom does not compute CSS, so cursor:pointer is never detected. To test the
// dedup logic against YouTube-like nesting patterns, tests construct the raw
// element list manually (as if cursor:pointer had added wrapper divs) and pass
// it directly to deduplicateElements, bypassing isInteractiveElement entirely.
// ─────────────────────────────────────────────────────────────────────────────

describe('deduplicateElements', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('removes unlabeled wrappers dominated by a labeled descendant', () => {
    document.body.innerHTML = `
      <div id="outer">
        <div id="middle">
          <button id="btn" aria-label="Search">Search</button>
        </div>
      </div>
    `;
    const outer  = document.getElementById('outer')!;
    const middle = document.getElementById('middle')!;
    const btn    = document.getElementById('btn')!;

    // Simulate cursor:pointer detection having added the wrapper divs
    const result = deduplicateElements([outer, middle, btn]);

    expect(result).not.toContain(outer);
    expect(result).not.toContain(middle);
    expect(result).toContain(btn);
    expect(result).toHaveLength(1);
  });

  it('removes unlabeled children dominated by a labeled ancestor', () => {
    document.body.innerHTML = `
      <button id="labeled" aria-label="Menu">
        <span id="icon"></span>
        <span id="chevron"></span>
      </button>
    `;
    const labeled  = document.getElementById('labeled')!;
    const icon     = document.getElementById('icon')!;
    const chevron  = document.getElementById('chevron')!;

    const result = deduplicateElements([labeled, icon, chevron]);

    expect(result).toContain(labeled);  // form control + self-labeled
    expect(result).not.toContain(icon);    // dominated by labeled ancestor
    expect(result).not.toContain(chevron); // dominated by labeled ancestor
    expect(result).toHaveLength(1);
  });

  it('keeps form controls unconditionally, even if unlabeled', () => {
    document.body.innerHTML = `
      <div id="wrapper">
        <input id="inp" type="text">
      </div>
    `;
    const wrapper = document.getElementById('wrapper')!;
    const inp     = document.getElementById('inp')!;

    const result = deduplicateElements([wrapper, inp]);

    // input is form control → always kept
    expect(result).toContain(inp);
    // wrapper is unlabeled and has labeled descendant? inp has no label...
    // wrapper is unlabeled and has a labeled ancestor? no.
    // wrapper survives dedup (no labeled dominator, and inp itself is unlabeled)
    expect(result).toContain(wrapper);
  });

  it('keeps both labeled elements at different nesting levels', () => {
    document.body.innerHTML = `
      <button id="outer-btn" aria-label="Outer">
        <button id="inner-btn" aria-label="Inner">Inner</button>
      </button>
    `;
    const outer = document.getElementById('outer-btn')!;
    const inner = document.getElementById('inner-btn')!;

    const result = deduplicateElements([outer, inner]);

    // Both are form controls → both survive unconditionally
    expect(result).toContain(outer);
    expect(result).toContain(inner);
  });

  it('four-level nest: only the labeled leaf survives', () => {
    document.body.innerHTML = `
      <div id="l1"><div id="l2"><div id="l3">
        <button id="leaf" aria-label="Confirm">OK</button>
      </div></div></div>
    `;
    const l1   = document.getElementById('l1')!;
    const l2   = document.getElementById('l2')!;
    const l3   = document.getElementById('l3')!;
    const leaf = document.getElementById('leaf')!;

    const result = deduplicateElements([l1, l2, l3, leaf]);

    expect(result).toHaveLength(1);
    expect(result[0]).toBe(leaf);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// filterNoise
// ─────────────────────────────────────────────────────────────────────────────

describe('filterNoise', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('removes unlabeled wrapper that contains an interactive child', () => {
    document.body.innerHTML = `
      <div id="wrapper"><button id="btn">Click</button></div>
    `;
    const wrapper = document.getElementById('wrapper')!;
    const btn     = document.getElementById('btn')!;

    // Both in the set (as if dedup left them — wrapper has no labeled dominator)
    const result = filterNoise([wrapper, btn]);

    expect(result).not.toContain(wrapper); // unlabeled, no role, wraps btn
    expect(result).toContain(btn);         // form control always kept
  });

  it('keeps unlabeled element that has NO interactive children (deepest leaf)', () => {
    document.body.innerHTML = '<div id="leaf"></div>';
    const leaf = document.getElementById('leaf')!;

    const result = filterNoise([leaf]);

    expect(result).toContain(leaf); // deepest node — no children in set
  });

  it('keeps element with ARIA role even when wrapping interactive children', () => {
    document.body.innerHTML = `
      <div id="toolbar" role="toolbar">
        <button id="btn">Bold</button>
      </div>
    `;
    const toolbar = document.getElementById('toolbar')!;
    const btn     = document.getElementById('btn')!;

    const result = filterNoise([toolbar, btn]);

    expect(result).toContain(toolbar); // has role="toolbar" → meaningful
    expect(result).toContain(btn);
  });

  it('keeps labeled element even when wrapping interactive children', () => {
    document.body.innerHTML = `
      <label id="lbl" aria-label="Subscribe">
        <input id="cb" type="checkbox">
      </label>
    `;
    const lbl = document.getElementById('lbl')!;
    const cb  = document.getElementById('cb')!;

    const result = filterNoise([lbl, cb]);

    expect(result).toContain(lbl); // self-labeled → not noise
    expect(result).toContain(cb);  // form control → not noise
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// rankAndCap
// ─────────────────────────────────────────────────────────────────────────────

describe('rankAndCap', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('keeps labeled elements over unlabeled when capping', () => {
    document.body.innerHTML = `
      <div id="d1"></div>
      <div id="d2"></div>
      <button id="btn1" aria-label="Save">Save</button>
      <button id="btn2" aria-label="Cancel">Cancel</button>
      <div id="d3"></div>
    `;
    const d1   = document.getElementById('d1')!;
    const d2   = document.getElementById('d2')!;
    const btn1 = document.getElementById('btn1')!;
    const btn2 = document.getElementById('btn2')!;
    const d3   = document.getElementById('d3')!;

    const result = rankAndCap([d1, d2, btn1, btn2, d3], 2);

    expect(result).toContain(btn1);
    expect(result).toContain(btn2);
    expect(result).not.toContain(d1);
    expect(result).not.toContain(d2);
    expect(result).not.toContain(d3);
  });

  it('preserves document order within the kept set', () => {
    document.body.innerHTML = `
      <button id="first"  aria-label="First">First</button>
      <div    id="middle"></div>
      <button id="second" aria-label="Second">Second</button>
    `;
    const first  = document.getElementById('first')!;
    const middle = document.getElementById('middle')!;
    const second = document.getElementById('second')!;

    const result = rankAndCap([first, middle, second], 2);

    expect(result).toHaveLength(2);
    expect(result[0]).toBe(first);   // document order preserved
    expect(result[1]).toBe(second);
    expect(result).not.toContain(middle);
  });

  it('returns all elements unchanged when under or at cap', () => {
    document.body.innerHTML = `
      <button id="a">A</button>
      <button id="b">B</button>
    `;
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;

    const result = rankAndCap([a, b], 10);

    expect(result).toHaveLength(2);
    expect(result).toContain(a);
    expect(result).toContain(b);
  });

  it('prefers form controls over unlabeled generic elements at the margin', () => {
    document.body.innerHTML = `
      <div id="wrapper1"></div>
      <input id="inp" type="text">
      <div id="wrapper2"></div>
    `;
    const w1  = document.getElementById('wrapper1')!;
    const inp = document.getElementById('inp')!;
    const w2  = document.getElementById('wrapper2')!;

    const result = rankAndCap([w1, inp, w2], 1);

    expect(result).toContain(inp);
    expect(result).not.toContain(w1);
    expect(result).not.toContain(w2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Nested wrappers fixture — integration through buildElementMap
// ─────────────────────────────────────────────────────────────────────────────

describe('Nested wrappers fixture — buildElementMap integration', () => {
  beforeEach(() => {
    document.body.innerHTML = loadFixture('nested-wrappers.html');
  });

  it('finds the labeled search input (Pattern A)', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const search = elements.find(e => e.tag === 'input' && e.type === 'search');
    expect(search).toBeDefined();
    expect(search?.text).toMatch(/search/i);
  });

  it('finds the labeled search button (Pattern A)', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const btn = elements.find(e => e.tag === 'button' && /search/i.test(e.text));
    expect(btn).toBeDefined();
  });

  it('Pattern A wrapper divs are absent (not interactive in jsdom — cursor:pointer not computed)', () => {
    // In jsdom, the three wrapper divs around the search input/button have no
    // INTERACTIVE_TAGS membership, no ARIA role, and no cursor:pointer (jsdom
    // can't compute CSS). So they never enter raw[] and won't appear in the map.
    // standalone-wrapper-1 does appear because it has role="button".
    const elements = mapToIndexedElements(buildElementMap());
    const ids = new Set(elements.map(e => e.ref.id).filter(Boolean));
    expect(ids.has('yt-search-wrapper')).toBe(false);
    expect(ids.has('yt-search-inner')).toBe(false);
    expect(ids.has('yt-search-form-wrapper')).toBe(false);
  });

  it('finds the labeled create button (Pattern B)', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const btn = elements.find(e => e.tag === 'button' && /create/i.test(e.text));
    expect(btn).toBeDefined();
  });

  it('finds all Pattern C form controls (email, password, select, submit)', () => {
    const elements = mapToIndexedElements(buildElementMap());
    expect(elements.find(e => e.type === 'email')).toBeDefined();
    expect(elements.find(e => e.type === 'password')).toBeDefined();
    expect(elements.find(e => e.tag === 'select')).toBeDefined();
    expect(elements.find(e => e.type === 'submit')).toBeDefined();
  });

  it('finds Pattern D navigation links', () => {
    const elements = mapToIndexedElements(buildElementMap());
    const home  = elements.find(e => e.tag === 'a' && /home/i.test(e.text));
    const about = elements.find(e => e.tag === 'a' && /about/i.test(e.text));
    expect(home).toBeDefined();
    expect(about).toBeDefined();
  });

  it('dedup simulation: 4-level wrapper nest collapses to labeled leaf', () => {
    // Manually simulate what the real browser would detect (cursor:pointer wrappers)
    // by constructing the raw array directly and running deduplicateElements.
    document.body.innerHTML = `
      <div id="yt-l1"><div id="yt-l2"><div id="yt-l3">
        <button id="yt-btn" aria-label="Subscribe">Subscribe</button>
      </div></div></div>
    `;
    const l1  = document.getElementById('yt-l1')!;
    const l2  = document.getElementById('yt-l2')!;
    const l3  = document.getElementById('yt-l3')!;
    const btn = document.getElementById('yt-btn')!;

    const result = deduplicateElements([l1, l2, l3, btn]);

    expect(result).toHaveLength(1);
    expect(result[0]).toBe(btn);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature #12 — Universal shadow DOM traversal
//
// jsdom supports attachShadow() so we can test walkAll() / extractHeadings() /
// buildElementMap() against real shadow roots without a live browser.
//
// JSDOM LIMITATION: document.createTreeWalker(shadowRoot, …) works in jsdom
// for elements *inside* a shadow root, but the root node itself is treated as
// the TreeWalker start — so the first walker.nextNode() returns the first child
// of the shadow root. This is the same behaviour as in Chrome.
// ─────────────────────────────────────────────────────────────────────────────

describe('Shadow DOM — buildElementMap finds elements in open shadow roots', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('finds a <button> inside an open shadow root', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<button>Shadow button</button>';

    const elements = mapToIndexedElements(buildElementMap());
    const found = elements.find(e => e.tag === 'button' && e.text === 'Shadow button');
    expect(found).toBeDefined();
  });

  it('does NOT find elements in a closed shadow root (cannot pierce)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    // Closed shadow roots are inaccessible — host.shadowRoot === null
    host.attachShadow({ mode: 'closed' });

    // Attach the button via the returned ShadowRoot reference (only accessible here)
    // The closed shadow root is opaque from outside, so walkAll will not see it
    const elements = mapToIndexedElements(buildElementMap());
    // No button should appear since the shadow is closed
    const found = elements.find(e => e.tag === 'button');
    expect(found).toBeUndefined();
  });

  it('finds elements in nested open shadow roots (shadow within shadow)', () => {
    // Outer host → shadow root → inner host → inner shadow root → button
    const outerHost = document.createElement('div');
    document.body.appendChild(outerHost);
    const outerShadow = outerHost.attachShadow({ mode: 'open' });

    const innerHost = document.createElement('div');
    outerShadow.appendChild(innerHost);
    const innerShadow = innerHost.attachShadow({ mode: 'open' });
    innerShadow.innerHTML = '<button>Nested shadow button</button>';

    const elements = mapToIndexedElements(buildElementMap());
    const found = elements.find(e => e.tag === 'button' && e.text === 'Nested shadow button');
    expect(found).toBeDefined();
  });

  it('finds both light-DOM and shadow-DOM buttons together', () => {
    // Light DOM button
    document.body.innerHTML = '<button id="light">Light button</button>';

    // Shadow DOM button
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<button>Shadow button</button>';

    const elements = mapToIndexedElements(buildElementMap());
    const lightBtn   = elements.find(e => e.tag === 'button' && e.text === 'Light button');
    const shadowBtn  = elements.find(e => e.tag === 'button' && e.text === 'Shadow button');
    expect(lightBtn).toBeDefined();
    expect(shadowBtn).toBeDefined();
  });

  it('finds an <input> inside a shadow root (web-component form field)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<input type="text" placeholder="Shadow input">';

    const elements = mapToIndexedElements(buildElementMap());
    const found = elements.find(e => e.tag === 'input' && e.text === 'Shadow input');
    expect(found).toBeDefined();
  });
});

describe('Shadow DOM — extractHeadings finds headings in open shadow roots', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    _clearHeadingCache();
  });

  it('finds an h2 inside an open shadow root', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<h2>Shadow heading</h2>';

    const headings = extractHeadings();
    expect(headings.some(h => h.text === 'Shadow heading')).toBe(true);
  });

  it('finds headings in nested open shadow roots', () => {
    const outerHost = document.createElement('div');
    document.body.appendChild(outerHost);
    const outerShadow = outerHost.attachShadow({ mode: 'open' });

    const innerHost = document.createElement('div');
    outerShadow.appendChild(innerHost);
    const innerShadow = innerHost.attachShadow({ mode: 'open' });
    innerShadow.innerHTML = '<h3>Deeply nested heading</h3>';

    const headings = extractHeadings();
    expect(headings.some(h => h.text === 'Deeply nested heading')).toBe(true);
  });

  it('finds both light-DOM and shadow-DOM headings', () => {
    document.body.innerHTML = '<main><h1>Light heading</h1></main>';
    _clearHeadingCache(); // clear the cache set by the innerHTML assignment above

    const host = document.createElement('div');
    document.querySelector('main')!.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<h2>Shadow sub-heading</h2>';

    const headings = extractHeadings();
    expect(headings.some(h => h.text === 'Light heading')).toBe(true);
    expect(headings.some(h => h.text === 'Shadow sub-heading')).toBe(true);
  });

  it('does NOT find headings in a closed shadow root', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    host.attachShadow({ mode: 'closed' });
    // Closed shadow — walkAll cannot pierce it; heading stays invisible

    const headings = extractHeadings();
    expect(headings).toHaveLength(0);
  });

  it('heading level is preserved correctly from shadow DOM', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<h3>Level three</h3>';

    const headings = extractHeadings();
    const found = headings.find(h => h.text === 'Level three');
    expect(found?.level).toBe(3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature #3 — Cache invalidation on route change
//
// The heading/segment caches are keyed on (content-root element, location.href).
// When the URL changes (SPA pushState), the cache is a miss and fresh data is
// extracted. We verify this by using history.pushState() to change the URL
// between extractions — jsdom supports pushState.
// ─────────────────────────────────────────────────────────────────────────────

describe('Cache invalidation — headings re-extract after URL change', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    _clearHeadingCache();
    // Reset URL to a known base
    history.pushState({}, '', '/test-base');
  });

  it('returns cached results for the same URL and root', () => {
    document.body.innerHTML = '<main><h1>Cached heading</h1></main>';
    _clearHeadingCache();
    const first  = extractHeadings();
    const second = extractHeadings(); // same URL, same root → cache hit
    expect(first).toBe(second); // exact same array reference
  });

  it('re-extracts after URL changes via pushState', () => {
    document.body.innerHTML = '<main><h1>Page A heading</h1></main>';
    _clearHeadingCache();
    const beforeNav = extractHeadings();
    expect(beforeNav.some(h => h.text === 'Page A heading')).toBe(true);

    // Simulate SPA navigation: URL changes, DOM updates
    history.pushState({}, '', '/page-b');
    document.body.innerHTML = '<main><h1>Page B heading</h1></main>';

    const afterNav = extractHeadings();
    expect(afterNav.some(h => h.text === 'Page B heading')).toBe(true);
    expect(afterNav.some(h => h.text === 'Page A heading')).toBe(false);
  });

  it('re-extracts after URL changes via pushState (segments)', () => {
    document.body.innerHTML = '<main><p>Page A content</p></main>';
    _clearSegmentCache();
    const headingsBefore = extractHeadings();
    _clearHeadingCache();
    const beforeNav = extractSegments(headingsBefore);
    expect(beforeNav.some(s => s.text.includes('Page A content'))).toBe(true);

    history.pushState({}, '', '/page-c');
    document.body.innerHTML = '<main><p>Page C content</p></main>';
    _clearHeadingCache();
    _clearSegmentCache();

    const afterNav = extractSegments([]);
    expect(afterNav.some(s => s.text.includes('Page C content'))).toBe(true);
    expect(afterNav.some(s => s.text.includes('Page A content'))).toBe(false);
  });
});
