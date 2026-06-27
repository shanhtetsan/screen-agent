/**
 * Unit tests for the auto-correct fallback (CHANGE 3) and the
 * repeated-action guard (CHANGE 4) in agent/corrections.ts.
 *
 * All functions under test are pure — no Chrome APIs, no DOM, no WebLLM.
 */

import { describe, it, expect } from 'vitest';
import { isFillableByMetadata, findFillableCandidate, isIdenticalRepeat } from '../src/agent/corrections';
import type { AgentStep } from '../src/shared/types';
import type { AgentAction } from '../src/agent/tools';

// ── Minimal element builder ────────────────────────────────────────────────────

function el(
  index: number,
  tag: string,
  text: string,
  type: string | null = null,
  role: string | null = null,
) {
  return { index, tag, text, type, role };
}

// ── isFillableByMetadata ───────────────────────────────────────────────────────

describe('isFillableByMetadata', () => {
  it('returns true for input type=text', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Search', 'text'))).toBe(true);
  });

  it('returns true for input type=search', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Search', 'search'))).toBe(true);
  });

  it('returns true for input type=email', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Email', 'email'))).toBe(true);
  });

  it('returns true for input type=password', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Password', 'password'))).toBe(true);
  });

  it('returns true for input with null type (no type attribute → defaults to text)', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Name', null))).toBe(true);
  });

  it('returns true for textarea', () => {
    expect(isFillableByMetadata(el(0, 'textarea', 'Message'))).toBe(true);
  });

  it('returns true for role=textbox', () => {
    expect(isFillableByMetadata(el(0, 'div', 'Edit', null, 'textbox'))).toBe(true);
  });

  it('returns true for role=searchbox', () => {
    expect(isFillableByMetadata(el(0, 'div', 'Search', null, 'searchbox'))).toBe(true);
  });

  it('returns true for role=combobox', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Country', null, 'combobox'))).toBe(true);
  });

  it('returns false for button', () => {
    expect(isFillableByMetadata(el(0, 'button', 'Submit'))).toBe(false);
  });

  it('returns false for a', () => {
    expect(isFillableByMetadata(el(0, 'a', 'Home'))).toBe(false);
  });

  it('returns false for input type=checkbox', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Accept', 'checkbox'))).toBe(false);
  });

  it('returns false for input type=submit', () => {
    expect(isFillableByMetadata(el(0, 'input', 'Go', 'submit'))).toBe(false);
  });

  it('returns false for div with no role', () => {
    expect(isFillableByMetadata(el(0, 'div', 'Wrapper'))).toBe(false);
  });
});

// ── findFillableCandidate ──────────────────────────────────────────────────────

describe('findFillableCandidate — CHANGE 3 auto-correct logic', () => {
  it('returns the search-labeled input when the model chose a button (YouTube case)', () => {
    const elements = [
      el(2,  'input',  'Search', 'text'),  // the real search box
      el(28, 'button', 'Playlists'),        // what the model incorrectly picked
      el(29, 'button', 'Music'),
    ];
    expect(findFillableCandidate(elements)).toBe(2);
  });

  it('returns the only fillable field when exactly one exists', () => {
    const elements = [
      el(0, 'button', 'Sign in'),
      el(1, 'input',  'Email', 'email'),
      el(2, 'a',      'Forgot password'),
    ];
    expect(findFillableCandidate(elements)).toBe(1);
  });

  it('prefers search-labeled field over generic fillable when multiple exist', () => {
    const elements = [
      el(0, 'input', 'Email', 'email'),   // fillable, not search-labeled
      el(1, 'input', 'Search', 'text'),   // fillable + search-labeled
      el(2, 'textarea', 'Notes'),         // fillable, not search-labeled
    ];
    expect(findFillableCandidate(elements)).toBe(1);
  });

  it('returns null when zero fillable fields exist', () => {
    const elements = [
      el(0, 'button', 'Submit'),
      el(1, 'a',      'Home'),
      el(2, 'div',    'Wrapper'),
    ];
    expect(findFillableCandidate(elements)).toBeNull();
  });

  it('returns null when multiple fillable fields exist with no search-label hint', () => {
    const elements = [
      el(0, 'input', 'First name', 'text'),
      el(1, 'input', 'Last name',  'text'),
      el(2, 'input', 'Email',      'email'),
    ];
    // Ambiguous — two+ fillables, none labelled "search"
    expect(findFillableCandidate(elements)).toBeNull();
  });

  it('matches "query" label as a search hint', () => {
    const elements = [
      el(0, 'input', 'Enter query', 'text'),
      el(1, 'button', 'Go'),
    ];
    expect(findFillableCandidate(elements)).toBe(0);
  });

  it('returns empty list gracefully — null', () => {
    expect(findFillableCandidate([])).toBeNull();
  });
});

// ── isIdenticalRepeat ──────────────────────────────────────────────────────────

function failedStep(tool: string, index: number): AgentStep {
  return {
    tool,
    params: { index },
    result: { success: false, message: 'Element is not a fillable text field' },
  };
}

function succeededStep(tool: string, index: number): AgentStep {
  return {
    tool,
    params: { index },
    result: { success: true, message: 'Done' },
  };
}

describe('isIdenticalRepeat — CHANGE 4 repeat guard', () => {
  it('returns false when history is empty (no previous step)', () => {
    const action: AgentAction = { tool: 'search', params: { index: 28, query: 'arsenal' } };
    expect(isIdenticalRepeat(undefined, action)).toBe(false);
  });

  it('returns false when the previous step succeeded', () => {
    const action: AgentAction = { tool: 'search', params: { index: 28, query: 'arsenal' } };
    expect(isIdenticalRepeat(succeededStep('search', 28), action)).toBe(false);
  });

  it('returns true for search with same index as last failed search', () => {
    const action: AgentAction = { tool: 'search', params: { index: 28, query: 'arsenal' } };
    expect(isIdenticalRepeat(failedStep('search', 28), action)).toBe(true);
  });

  it('returns true for input_text with same index as last failed input_text', () => {
    const action: AgentAction = { tool: 'input_text', params: { index: 5, text: 'hello' } };
    expect(isIdenticalRepeat(failedStep('input_text', 5), action)).toBe(true);
  });

  it('returns true for click_element with same index as last failed click', () => {
    const action: AgentAction = { tool: 'click_element', params: { index: 10 } };
    expect(isIdenticalRepeat(failedStep('click_element', 10), action)).toBe(true);
  });

  it('returns false when the index is different (model tried a new element)', () => {
    const action: AgentAction = { tool: 'search', params: { index: 2, query: 'arsenal' } };
    expect(isIdenticalRepeat(failedStep('search', 28), action)).toBe(false);
  });

  it('returns false when the tool is different', () => {
    const action: AgentAction = { tool: 'input_text', params: { index: 28, text: 'hi' } };
    expect(isIdenticalRepeat(failedStep('search', 28), action)).toBe(false);
  });

  it('returns false for scroll (no index) even after a failed scroll', () => {
    const action: AgentAction = { tool: 'scroll', params: { down: true, pixels: 300 } };
    const lastScroll: AgentStep = {
      tool: 'scroll',
      params: { down: true, pixels: 300 },
      result: { success: false, message: 'cannot scroll' },
    };
    expect(isIdenticalRepeat(lastScroll, action)).toBe(false);
  });

  it('prevents re-execution of the YouTube scenario: search index 28 after search 28 failed', () => {
    // Simulates: step 0 → search(28) → fail. Model emits search(28) again on step 1.
    const failedSearch = failedStep('search', 28);
    const repeatedAction: AgentAction = { tool: 'search', params: { index: 28, query: 'arsenal highlights' } };
    expect(isIdenticalRepeat(failedSearch, repeatedAction)).toBe(true);
  });
});
