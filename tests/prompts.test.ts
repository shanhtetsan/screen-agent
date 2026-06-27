/**
 * Unit tests for assembleUserPrompt's [TEXT FIELD] annotation (CHANGE 1).
 *
 * assembleUserPrompt receives serialized IndexedElement arrays (no DOM refs).
 * These tests construct minimal element objects to verify that:
 *   ✓ <input type="text">  gets annotated
 *   ✓ <input type="search"> gets annotated
 *   ✓ <textarea>           gets annotated
 *   ✓ role="textbox"       gets annotated (covers contenteditable+role pattern)
 *   ✓ role="searchbox"     gets annotated
 *   ✓ role="combobox"      gets annotated
 *   ✓ <input type="email"> gets annotated
 *   ✗ <button>             NOT annotated
 *   ✗ <a>                  NOT annotated
 *   ✗ <input type="checkbox"> NOT annotated
 *   ✗ <div> (no role)      NOT annotated
 *
 * No Chrome APIs, no DOM, no WebLLM — pure function under test.
 */

import { describe, it, expect } from 'vitest';
import { assembleUserPrompt, getSystemPrompt } from '../src/agent/prompts';
import type { IndexedElement } from '../src/shared/types';

// Builds a minimal IndexedElement; ref is cast since prompts.ts never touches it
function el(
  index: number,
  tag: string,
  text: string,
  type: string | null = null,
  role: string | null = null,
): IndexedElement {
  return { index, tag, text, type, role, ref: null as unknown as Element };
}

function getLine(output: string, index: number): string {
  // Find the line starting with [<index>]
  const match = output.match(new RegExp(`^\\[${index}\\].*$`, 'm'));
  return match ? match[0] : '';
}

describe('getSystemPrompt — action guidance sections', () => {
  it('contains navigate_to_section in the tool list', () => {
    expect(getSystemPrompt()).toContain('navigate_to_section');
  });

  it('contains CLICKING section', () => {
    expect(getSystemPrompt()).toContain('CLICKING');
  });

  it('instructs not to use search tool for click commands', () => {
    expect(getSystemPrompt()).toContain('Do NOT use the search tool for click commands');
  });

  it('contains NAVIGATING TO SECTIONS section', () => {
    expect(getSystemPrompt()).toContain('NAVIGATING TO SECTIONS');
  });

  it('routes "go to X" on content pages to navigate_to_section, not search', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('navigate_to_section');
    // navigate_to_section is scoped to content/article pages; app navigation uses click_element
    expect(prompt).toContain('NAVIGATING TO SECTIONS (article/content pages only)');
    // search must never be used for navigation
    expect(prompt).toContain('Do NOT use click_element or search for section navigation');
  });

  it('contains TYPING AND SEARCHING scoped to explicit search tasks', () => {
    expect(getSystemPrompt()).toContain('Only use search or input_text when the user explicitly wants to type or run a search query');
  });
});

describe('assembleUserPrompt — [TEXT FIELD] annotation', () => {
  const base = { task: 'test', history: [] };

  it('annotates <input type="text">', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'input', 'Search', 'text')] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('annotates <input type="search">', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'input', 'Search', 'search')] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('annotates <input type="email">', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'input', 'Email', 'email')] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('annotates <input> with no type attribute (null → defaults to text)', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'input', 'Name', null)] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('annotates <textarea>', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'textarea', 'Message')] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('annotates role="textbox" (covers contenteditable divs with proper ARIA)', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'div', 'Edit', null, 'textbox')] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('annotates role="searchbox"', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'div', 'Search', null, 'searchbox')] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('annotates role="combobox"', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'input', 'Country', null, 'combobox')] });
    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
  });

  it('does NOT annotate <button>', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'button', 'Submit')] });
    expect(getLine(out, 0)).not.toContain('[TEXT FIELD');
  });

  it('does NOT annotate <a>', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'a', 'Home')] });
    expect(getLine(out, 0)).not.toContain('[TEXT FIELD');
  });

  it('does NOT annotate <input type="checkbox">', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'input', 'Accept', 'checkbox')] });
    expect(getLine(out, 0)).not.toContain('[TEXT FIELD');
  });

  it('does NOT annotate <input type="submit">', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'input', 'Go', 'submit')] });
    expect(getLine(out, 0)).not.toContain('[TEXT FIELD');
  });

  it('does NOT annotate <div> with no role', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(0, 'div', 'Wrapper')] });
    expect(getLine(out, 0)).not.toContain('[TEXT FIELD');
  });

  it('mixed list: only text-accepting elements are annotated', () => {
    const elements = [
      el(0, 'input', 'Search', 'text'),   // ✓
      el(1, 'button', 'Playlists'),        // ✗
      el(2, 'textarea', 'Notes'),          // ✓
      el(3, 'a', 'Home'),                  // ✗
      el(4, 'input', 'Accept', 'checkbox'),// ✗
    ];
    const out = assembleUserPrompt({ ...base, elements });

    expect(getLine(out, 0)).toContain('[TEXT FIELD — type here]');
    expect(getLine(out, 1)).not.toContain('[TEXT FIELD');
    expect(getLine(out, 2)).toContain('[TEXT FIELD — type here]');
    expect(getLine(out, 3)).not.toContain('[TEXT FIELD');
    expect(getLine(out, 4)).not.toContain('[TEXT FIELD');
  });

  it('annotated line format: [index] <tag> "label" [TEXT FIELD — type here]', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(2, 'input', 'Search', 'text')] });
    expect(getLine(out, 2)).toBe('[2] <input> "Search" [TEXT FIELD — type here]');
  });

  it('non-fillable line format: [index] <tag> "label" (no trailing annotation)', () => {
    const out = assembleUserPrompt({ ...base, elements: [el(28, 'button', 'Playlists')] });
    expect(getLine(out, 28)).toBe('[28] <button> "Playlists"');
  });
});
