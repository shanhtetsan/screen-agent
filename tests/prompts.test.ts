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

  it('contains high-priority navigation vs information intent guidance', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('decide whether the user wants to MOVE');
    expect(prompt).toContain('wants INFORMATION');
    expect(prompt).toContain('Mentioning a section title alone is NOT sufficient reason to navigate');
    expect(prompt).toContain('the Q&A system can retrieve that section');
  });

  it('routes information requests about sections to answer_question', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('"tell me about Club career"');
    expect(prompt).toContain('"summarize Club career"');
    expect(prompt).toContain('"explain the Club career section"');
    expect(prompt).toContain('"what are the main sections of this page"');
    expect(prompt).toContain('answer_question for:');
  });

  it('contains few-shot examples distinguishing section navigation from section Q&A', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('User: Go to Club career.');
    expect(prompt).toContain('{"tool":"navigate_to_section","params":{"target":"Club career"}}');
    expect(prompt).toContain('User: Tell me about Club career.');
    expect(prompt).toContain('{"tool":"answer_question","params":{"question":"Tell me about Club career."}}');
    expect(prompt).toContain('User: What are the main sections of this page?');
    expect(prompt).toContain('{"tool":"answer_question","params":{"question":"What are the main sections of this page?"}}');
  });

  it('routes "go to X" on content pages to navigate_to_section, not search', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('navigate_to_section');
    // navigate_to_section is scoped to content/article pages; app navigation uses click_element
    expect(prompt).toContain('NAVIGATING TO SECTIONS (article/content pages only)');
    // LMS and app pages must NEVER use navigate_to_section — the new wording is explicit
    expect(prompt).toContain('NEVER use navigate_to_section on: web apps, LMS');
  });

  it('contains TYPING AND SEARCHING scoped to explicit search tasks', () => {
    expect(getSystemPrompt()).toContain('Only use search or input_text when the user explicitly wants to type or run a search query');
  });

  it('explicitly forbids calling done when target is not visible', () => {
    const prompt = getSystemPrompt();
    // done tool description must warn against premature termination
    expect(prompt).toContain('NEVER call done just because the target label is not in the current list');
  });

  it('contains CRITICAL warning to open menus before giving up', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('CRITICAL');
    expect(prompt).toContain('DO NOT call done');
  });

  it('contains semantic mapping examples (grades → assessment)', () => {
    const prompt = getSystemPrompt();
    // Concrete semantic mappings help the small model pick the right menu on step 0
    expect(prompt).toContain('"Grades"');
    expect(prompt).toContain('"Assessment"');
  });

  it('instructs done(false) only after trying plausible menus', () => {
    expect(getSystemPrompt()).toContain('Only call done(success:false) AFTER you have opened the plausible menus');
  });

  it('contains a "FIRST CHECK" primacy block positioned before the tool list', () => {
    const prompt = getSystemPrompt();
    const firstCheckIdx = prompt.indexOf('FIRST CHECK');
    const toolListIdx = prompt.indexOf('Available tools');
    expect(firstCheckIdx).toBeGreaterThan(-1);
    expect(toolListIdx).toBeGreaterThan(-1);
    expect(firstCheckIdx).toBeLessThan(toolListIdx);
  });

  it('FIRST CHECK block tells the model answer_question is the only correct tool for a question', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('your ONLY correct tool is answer_question');
    expect(prompt).toContain('even if you see a search box, a matching link, or a relevant menu item');
  });

  it('search tool description warns against answering questions with it', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('Do NOT use this to answer a question about page content, even if a search box is visible');
  });

  it('navigate_to_section tool description warns against answering questions with it', () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain('Do NOT use this to answer a question about a section — use answer_question instead');
  });
});

describe('assembleUserPrompt — step-0 navigation hint', () => {
  const elements = [
    { index: 0, tag: 'button', text: 'Assessment', type: null, role: null, ref: null as unknown as Element },
  ];

  it('adds a menu-hint note on step 0 for "go to" tasks', () => {
    const out = assembleUserPrompt({ task: 'go to grades', history: [], elements });
    expect(out).toContain('<note>');
    expect(out).toContain('collapsed menu');
    expect(out).toContain('Do NOT call done yet');
  });

  it('adds a menu-hint note for "open" tasks', () => {
    const out = assembleUserPrompt({ task: 'open settings', history: [], elements });
    expect(out).toContain('<note>');
  });

  it('does NOT add menu hint for non-navigation tasks (question)', () => {
    const out = assembleUserPrompt({ task: 'what is on this page', history: [], elements });
    expect(out).not.toContain('<note>');
  });

  it('does NOT add menu hint for information requests that mention sections', () => {
    const questions = [
      'tell me about Club career',
      'tell me more about the Club career section',
      'explain the Club career section',
      'summarize Club career',
      'what are the main sections of this page',
      'find information about Club career',
    ];

    for (const task of questions) {
      const out = assembleUserPrompt({ task, history: [], elements });
      expect(out).not.toContain('<note>');
    }
  });

  it('does NOT add menu hint on steps after the first (history present)', () => {
    const history = [{
      tool: 'click_element',
      params: { index: 0, _clickLabel: 'Assessment' },
      result: { success: true, message: 'Clicked Assessment' },
    }];
    const out = assembleUserPrompt({ task: 'go to grades', history, elements });
    expect(out).not.toContain('<note>');
    // step_context is present instead
    expect(out).toContain('<step_context>');
  });
});

describe('assembleUserPrompt — information-request <hint> reinforcement', () => {
  const elements = [
    { index: 0, tag: 'button', text: 'Search', type: null, role: null, ref: null as unknown as Element },
  ];

  it('adds the <hint> block for information-style tasks', () => {
    const infoTasks = [
      'what is this page about',
      'summarize this page',
      'how many sections does this page have?',
      'where was Lille Ship constructed?',
      'what are the main sections of this page?',
    ];
    for (const task of infoTasks) {
      const out = assembleUserPrompt({ task, history: [], elements });
      expect(out).toContain('<hint>');
      expect(out).toContain('You MUST use answer_question');
    }
  });

  it('does NOT add the <hint> block for action-style tasks', () => {
    const actionTasks = [
      'go to grades',
      'click submit',
      'search for test query',
    ];
    for (const task of actionTasks) {
      const out = assembleUserPrompt({ task, history: [], elements });
      expect(out).not.toContain('<hint>');
    }
  });

  it('reinforces the <hint> on later steps too, not just step 0', () => {
    const history = [{
      tool: 'search',
      params: { index: 0, query: 'Lille Ship' },
      result: { success: false, message: 'Element is not a fillable text field' },
    }];
    const out = assembleUserPrompt({ task: 'where was Lille Ship constructed?', history, elements });
    expect(out).toContain('<hint>');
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
