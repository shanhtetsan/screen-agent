/**
 * Unit tests for section navigation (fixes applied):
 *
 *   FIX 1 — resolveDirectionalScroll: "go to bottom/top/up/down" routes to scroll,
 *            never to heading matcher.
 *   FIX 2 — isHeadingVisible: hidden/aria-hidden pseudo-headings excluded from
 *            extractHeadings(); only real visible headings are navigation targets.
 *   FIX 3 — findMatchingHeading: token-overlap fallback removed; only real
 *            substring matches qualify. "no match" returns null, not junk.
 *   FIX 4 — parseHeadingOrdinal: "heading N" / "Nth heading" resolved positionally.
 *   FIX 5 — Flexible tier: every significant query word must appear in heading.
 *            "go to Roman" now matches "Roman Barcelona".
 *   FIX 6 — SCROLL_TO_ELEMENT: getElementById primary, body-relative xpath fallback.
 *
 * No Chrome APIs, no WebLLM — pure function tests plus DOM fixture tests.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { findMatchingHeading, resolveDirectionalScroll, parseHeadingOrdinal } from '../src/agent/qa';
import { isHeadingVisible, extractHeadings } from '../src/content/extraction/headings';
import { parseAction } from '../src/agent/tools';
import type { Heading } from '../src/shared/types';

// ── helpers ────────────────────────────────────────────────────────────────────

function h(level: number, text: string, xpath = `//h${level}[1]`): Heading {
  return { level, text, xpath };
}

// ── FIX 1: resolveDirectionalScroll ───────────────────────────────────────────

describe('resolveDirectionalScroll', () => {
  it('"bottom" → scroll down (large pixels)', () => {
    const r = resolveDirectionalScroll('bottom');
    expect(r).not.toBeNull();
    expect(r!.params.down).toBe(true);
    expect(r!.params.pixels).toBeGreaterThan(0);
    expect(r!.successMessage).toMatch(/bottom/i);
  });

  it('"top" → scroll up (large pixels)', () => {
    const r = resolveDirectionalScroll('top');
    expect(r).not.toBeNull();
    expect(r!.params.down).toBe(false);
    expect(r!.successMessage).toMatch(/top/i);
  });

  it('"beginning" → scroll up', () => {
    expect(resolveDirectionalScroll('beginning')?.params.down).toBe(false);
  });

  it('"start" → scroll up', () => {
    expect(resolveDirectionalScroll('start')?.params.down).toBe(false);
  });

  it('"end" → scroll down', () => {
    expect(resolveDirectionalScroll('end')?.params.down).toBe(true);
  });

  it('"down" → scroll down (viewport-relative, pixels = 0)', () => {
    const r = resolveDirectionalScroll('down');
    expect(r).not.toBeNull();
    expect(r!.params.down).toBe(true);
    expect(r!.params.pixels).toBe(0);
  });

  it('"up" → scroll up (viewport-relative, pixels = 0)', () => {
    const r = resolveDirectionalScroll('up');
    expect(r).not.toBeNull();
    expect(r!.params.down).toBe(false);
    expect(r!.params.pixels).toBe(0);
  });

  it('"the bottom of the page" → scroll down (phrase extraction)', () => {
    const r = resolveDirectionalScroll('the bottom of the page');
    expect(r).not.toBeNull();
    expect(r!.params.down).toBe(true);
  });

  it('"the top of the page" → scroll up', () => {
    expect(resolveDirectionalScroll('the top of the page')?.params.down).toBe(false);
  });

  it('"go to history" → null (real section name, not directional)', () => {
    expect(resolveDirectionalScroll('history')).toBeNull();
  });

  it('"external links" → null', () => {
    expect(resolveDirectionalScroll('external links')).toBeNull();
  });

  it('"see also" → null', () => {
    expect(resolveDirectionalScroll('see also')).toBeNull();
  });

  it('empty string → null', () => {
    expect(resolveDirectionalScroll('')).toBeNull();
  });
});

// ── FIX 2: isHeadingVisible ───────────────────────────────────────────────────

describe('isHeadingVisible', () => {
  let el: HTMLHeadingElement;

  beforeEach(() => {
    document.body.innerHTML = '';
    el = document.createElement('h2');
    el.textContent = 'History';
    document.body.appendChild(el);
  });

  it('returns true for a plain visible heading', () => {
    expect(isHeadingVisible(el)).toBe(true);
  });

  it('returns false for aria-hidden="true" on the element itself', () => {
    el.setAttribute('aria-hidden', 'true');
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false when element is inside an aria-hidden container', () => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('aria-hidden', 'true');
    document.body.appendChild(wrapper);
    wrapper.appendChild(el);
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false for display:none (inline style)', () => {
    (el as HTMLElement).style.display = 'none';
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false for visibility:hidden', () => {
    (el as HTMLElement).style.visibility = 'hidden';
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false when inside .sr-only container', () => {
    const wrapper = document.createElement('div');
    wrapper.className = 'sr-only';
    document.body.appendChild(wrapper);
    wrapper.appendChild(el);
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false when inside .visually-hidden container', () => {
    const wrapper = document.createElement('div');
    wrapper.className = 'visually-hidden';
    document.body.appendChild(wrapper);
    wrapper.appendChild(el);
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false when inside .screen-reader-only container', () => {
    const wrapper = document.createElement('div');
    wrapper.className = 'screen-reader-only';
    document.body.appendChild(wrapper);
    wrapper.appendChild(el);
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false for bare keyboard-shortcut text "[ctrl-option-h]"', () => {
    el.textContent = '[ctrl-option-h]';
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns false for bare bracket shortcut "[alt-home]"', () => {
    el.textContent = '[alt-home]';
    expect(isHeadingVisible(el)).toBe(false);
  });

  it('returns true for a heading that contains a shortcut hint alongside real text', () => {
    // "History [edit]" has real content — the shortcut is supplementary
    el.textContent = 'History [edit]';
    // This is NOT bare bracket-only text, so should remain visible
    expect(isHeadingVisible(el)).toBe(true);
  });
});

// ── FIX 2: extractHeadings filters hidden headings ────────────────────────────

describe('extractHeadings — hidden heading exclusion', () => {
  it('includes visible heading, excludes aria-hidden pseudo-heading', () => {
    document.body.innerHTML = `
      <article>
        <h2>History</h2>
        <h2 aria-hidden="true">Past revisions of this page</h2>
      </article>
    `;
    const headings = extractHeadings();
    const texts = headings.map(h => h.text);
    expect(texts).toContain('History');
    expect(texts).not.toContain('Past revisions of this page');
  });

  it('includes visible heading, excludes sr-only container heading', () => {
    document.body.innerHTML = `
      <article>
        <h2>Players</h2>
        <div class="sr-only"><h2>Screen reader only heading</h2></div>
      </article>
    `;
    const headings = extractHeadings();
    const texts = headings.map(h => h.text);
    expect(texts).toContain('Players');
    expect(texts).not.toContain('Screen reader only heading');
  });

  it('excludes heading with display:none', () => {
    document.body.innerHTML = `
      <article>
        <h2>Geography</h2>
        <h2 style="display:none">Hidden section</h2>
      </article>
    `;
    const headings = extractHeadings();
    const texts = headings.map(h => h.text);
    expect(texts).toContain('Geography');
    expect(texts).not.toContain('Hidden section');
  });

  it('excludes bare keyboard-shortcut pseudo-heading', () => {
    document.body.innerHTML = `
      <article>
        <h2>History</h2>
        <h2 aria-hidden="true">[ctrl-option-h]</h2>
      </article>
    `;
    const headings = extractHeadings();
    const texts = headings.map(h => h.text);
    expect(texts).toContain('History');
    expect(texts.every(t => !t.startsWith('['))).toBe(true);
  });
});

// ── FIX 3: findMatchingHeading — tightened (no token-overlap fallback) ────────

describe('findMatchingHeading', () => {
  const headings = [
    h(1, 'History'),
    h(2, 'Early history'),
    h(1, 'Geography'),
    h(2, 'Climate'),
    h(2, 'See also'),
  ];

  // ── Positive matches (real substring match)

  it('resolves "go to history section" → History', () => {
    expect(findMatchingHeading('go to history section', headings)?.text).toBe('History');
  });

  it('resolves "go to history" → History', () => {
    expect(findMatchingHeading('go to history', headings)?.text).toBe('History');
  });

  it('resolves "navigate to geography" → Geography', () => {
    expect(findMatchingHeading('navigate to geography', headings)?.text).toBe('Geography');
  });

  it('resolves "jump to climate" → Climate', () => {
    expect(findMatchingHeading('jump to climate', headings)?.text).toBe('Climate');
  });

  it('prefers longer match — "early history" wins over "history"', () => {
    expect(findMatchingHeading('go to early history', headings)?.text).toBe('Early history');
  });

  it('is case-insensitive', () => {
    expect(findMatchingHeading('go to HISTORY', headings)?.text).toBe('History');
  });

  it('resolves "go to see also" → See also', () => {
    expect(findMatchingHeading('go to see also', headings)?.text).toBe('See also');
  });

  it('returns the heading object including its xpath', () => {
    const match = findMatchingHeading('go to geography', headings);
    expect(match?.xpath).toBe(headings[2].xpath);
  });

  // ── Negative matches — no junk fallback

  it('returns null when no heading matches (no token-overlap fallback)', () => {
    // "economy" shares no substring with any heading
    expect(findMatchingHeading('go to economy', headings)).toBeNull();
  });

  it('returns null for generic question with no heading name', () => {
    expect(findMatchingHeading('what year was this founded', headings)).toBeNull();
  });

  it('returns null for empty headings list', () => {
    expect(findMatchingHeading('go to history', [])).toBeNull();
  });

  it('does not match on partial-word token overlap (old Bug A)', () => {
    // "historical" shares a token root with "history" but is a different word
    // With old fallback: "historical".split → ["historical"] → hl.includes("historical")? No.
    // This actually never fired the fallback either, but verify no regression.
    expect(findMatchingHeading('what is the historical context', [h(1, 'History')])).toBeNull();
  });
});

// ── parseAction — navigate_to_section (existing, guarding against regression) ──

describe('parseAction — navigate_to_section', () => {
  it('parses navigate_to_section with a target string', () => {
    const action = parseAction('{"tool": "navigate_to_section", "params": {"target": "History"}}');
    expect(action.tool).toBe('navigate_to_section');
    if (action.tool === 'navigate_to_section') {
      expect(action.params.target).toBe('History');
    }
  });

  it('parses navigate_to_section with multi-word target', () => {
    const action = parseAction('{"tool": "navigate_to_section", "params": {"target": "Early history"}}');
    expect(action.tool).toBe('navigate_to_section');
    if (action.tool === 'navigate_to_section') {
      expect(action.params.target).toBe('Early history');
    }
  });

  it('parses navigate_to_section with directional target (loop handles the routing)', () => {
    const action = parseAction('{"tool": "navigate_to_section", "params": {"target": "bottom"}}');
    // The loop will call resolveDirectionalScroll on this — parseAction passes it through
    expect(action.tool).toBe('navigate_to_section');
    if (action.tool === 'navigate_to_section') {
      expect(action.params.target).toBe('bottom');
    }
  });

  it('falls back to done when target is missing', () => {
    const action = parseAction('{"tool": "navigate_to_section", "params": {}}');
    expect(action.tool).toBe('done');
    if (action.tool === 'done') {
      expect(action.params.success).toBe(false);
    }
  });

  it('falls back to done when target is not a string', () => {
    const action = parseAction('{"tool": "navigate_to_section", "params": {"target": 42}}');
    expect(action.tool).toBe('done');
  });

  it('does not conflict with existing click_element parsing', () => {
    const action = parseAction('{"tool": "click_element", "params": {"index": 5}}');
    expect(action.tool).toBe('click_element');
  });

  it('does not conflict with existing search parsing', () => {
    const action = parseAction('{"tool": "search", "params": {"index": 2, "query": "arsenal highlights"}}');
    expect(action.tool).toBe('search');
    if (action.tool === 'search') {
      expect(action.params.index).toBe(2);
      expect(action.params.query).toBe('arsenal highlights');
    }
  });
});

// ── FIX 4: parseHeadingOrdinal ────────────────────────────────────────────────

describe('parseHeadingOrdinal', () => {
  it('"heading 2" → 2', () => {
    expect(parseHeadingOrdinal('heading 2')).toBe(2);
  });

  it('"heading 10" → 10', () => {
    expect(parseHeadingOrdinal('heading 10')).toBe(10);
  });

  it('"go to heading 3" → 3 (phrase with leading words)', () => {
    expect(parseHeadingOrdinal('go to heading 3')).toBe(3);
  });

  it('"heading two" → 2', () => {
    expect(parseHeadingOrdinal('heading two')).toBe(2);
  });

  it('"heading five" → 5', () => {
    expect(parseHeadingOrdinal('heading five')).toBe(5);
  });

  it('"second heading" → 2', () => {
    expect(parseHeadingOrdinal('second heading')).toBe(2);
  });

  it('"third heading" → 3', () => {
    expect(parseHeadingOrdinal('third heading')).toBe(3);
  });

  it('"3rd heading" → 3', () => {
    expect(parseHeadingOrdinal('3rd heading')).toBe(3);
  });

  it('"4th heading" → 4', () => {
    expect(parseHeadingOrdinal('4th heading')).toBe(4);
  });

  it('"Roman Barcelona" → null (no ordinal pattern)', () => {
    expect(parseHeadingOrdinal('Roman Barcelona')).toBeNull();
  });

  it('"heading" alone → null (no number)', () => {
    expect(parseHeadingOrdinal('heading')).toBeNull();
  });

  it('"2 heading" → null (wrong order without ordinal suffix)', () => {
    expect(parseHeadingOrdinal('2 heading')).toBeNull();
  });
});

// ── FIX 4: findMatchingHeading ordinal integration ────────────────────────────

describe('findMatchingHeading — ordinal positional resolution', () => {
  const headings: Heading[] = [
    { level: 2, text: 'Names',           xpath: '//h2[1]' },
    { level: 2, text: 'History',         xpath: '//h2[2]' },
    { level: 3, text: 'Roman Barcelona', xpath: '//h3[1]' },
    { level: 3, text: 'Geography',       xpath: '//h3[2]' },
    { level: 2, text: 'Economy',         xpath: '//h2[3]' },
  ];

  it('"heading 1" → first heading (Names)', () => {
    expect(findMatchingHeading('heading 1', headings)?.text).toBe('Names');
  });

  it('"heading 2" → second heading (History)', () => {
    expect(findMatchingHeading('heading 2', headings)?.text).toBe('History');
  });

  it('"heading 3" → third heading (Roman Barcelona)', () => {
    expect(findMatchingHeading('heading 3', headings)?.text).toBe('Roman Barcelona');
  });

  it('"go to heading 5" → fifth heading (Economy)', () => {
    expect(findMatchingHeading('go to heading 5', headings)?.text).toBe('Economy');
  });

  it('"second heading" → History', () => {
    expect(findMatchingHeading('second heading', headings)?.text).toBe('History');
  });

  it('"heading 6" → null when beyond list length', () => {
    expect(findMatchingHeading('heading 6', headings)).toBeNull();
  });

  it('"heading 0" → null (1-based, 0 is invalid)', () => {
    expect(findMatchingHeading('heading 0', headings)).toBeNull();
  });
});

// ── FIX 5: Flexible word-overlap tier (tier 4) ───────────────────────────────

describe('findMatchingHeading — flexible tier 4', () => {
  const headings: Heading[] = [
    { level: 2, text: 'History',                           xpath: '//h2[1]' },
    { level: 3, text: 'Roman Barcelona',                    xpath: '//h3[1]' },
    { level: 3, text: 'Spanish Civil War and Franco period', xpath: '//h3[2]' },
    { level: 2, text: 'Geography',                          xpath: '//h2[2]' },
    { level: 2, text: 'Economy',                            xpath: '//h2[3]' },
  ];

  it('"go to Roman" → Roman Barcelona (sig word "roman" in heading)', () => {
    expect(findMatchingHeading('go to Roman', headings)?.text).toBe('Roman Barcelona');
  });

  it('"navigate to Spanish civil war" → Spanish Civil War… heading', () => {
    const r = findMatchingHeading('navigate to Spanish civil war', headings);
    expect(r?.text).toBe('Spanish Civil War and Franco period');
  });

  it('"go to Franco" → Spanish Civil War… heading', () => {
    expect(findMatchingHeading('go to Franco', headings)?.text).toBe('Spanish Civil War and Franco period');
  });

  it('"go to economy" → Economy (single sig word exact in heading)', () => {
    expect(findMatchingHeading('go to economy', headings)?.text).toBe('Economy');
  });

  it('"go to geography" → Geography via tier 2 (q.includes(hl))', () => {
    // Tier 2 fires first — verifying tier 4 does not break tier 2 priority
    expect(findMatchingHeading('go to geography', headings)?.text).toBe('Geography');
  });

  it('returns null when sig words do NOT appear in any heading', () => {
    // "culture" and "sports" are not in any heading above
    expect(findMatchingHeading('go to culture and sports', headings)).toBeNull();
  });

  it('tier 4 requires ALL sig words to appear (prevents partial false positives)', () => {
    // "roman" is in "Roman Barcelona", but "medieval" is NOT → no match
    expect(findMatchingHeading('go to roman medieval', headings)).toBeNull();
  });

  it('question-pattern words do not trigger false tier 4 matches', () => {
    // "what", "year", "was" — none appear in heading texts → null
    expect(findMatchingHeading('what year was this founded', headings)).toBeNull();
  });

  it('"go to economy" — still null when economy is NOT in headings list', () => {
    // Only ['History', 'Early history', 'Geography', 'Climate', 'See also']
    const small = [
      { level: 1, text: 'History',       xpath: '//h1[1]' },
      { level: 2, text: 'Early history', xpath: '//h2[1]' },
      { level: 1, text: 'Geography',     xpath: '//h1[2]' },
      { level: 2, text: 'Climate',       xpath: '//h2[2]' },
      { level: 2, text: 'See also',      xpath: '//h2[3]' },
    ];
    expect(findMatchingHeading('go to economy', small)).toBeNull();
  });
});
