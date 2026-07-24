/**
 * Unit tests for the auto-correct fallback (CHANGE 3) and the
 * repeated-action guard (CHANGE 4) in agent/corrections.ts.
 *
 * All functions under test are pure — no Chrome APIs, no DOM, no WebLLM.
 */

import { describe, it, expect } from 'vitest';
import { isFillableByMetadata, findFillableCandidate, getFillableFields, isIdenticalRepeat, isUnproductiveRepeat } from '../src/agent/corrections';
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

// ── getFillableFields ──────────────────────────────────────────────────────────

describe('getFillableFields — guided-form field extraction', () => {
  it('returns index/label/isPassword for each fillable field, in page order', () => {
    const elements = [
      el(1, 'input', 'Email', 'text'),
      el(2, 'input', 'Password', 'password'),
      el(3, 'button', 'Sign up'),
    ];
    expect(getFillableFields(elements)).toEqual([
      { index: 1, label: 'Email', isPassword: false },
      { index: 2, label: 'Password', isPassword: true },
    ]);
  });

  it('returns an empty array when there are no fillable fields', () => {
    const elements = [el(0, 'button', 'Submit'), el(1, 'a', 'Home')];
    expect(getFillableFields(elements)).toEqual([]);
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

// ── isUnproductiveRepeat ───────────────────────────────────────────────────────

function clickStep(label: string, index: number, success = true): AgentStep {
  return {
    tool: 'click_element',
    params: { index, _clickLabel: label },
    result: { success, message: success ? `Clicked "${label}"` : 'Failed' },
  };
}

function mkEl(index: number, text: string) {
  return { index, tag: 'button', text, type: null, role: null };
}

describe('isUnproductiveRepeat — label-based productive-repeat guard', () => {
  it('blocks same-label back-to-back clicks (both succeeded)', () => {
    const history = [clickStep('Tools', 11, true)];
    const action: AgentAction = { tool: 'click_element', params: { index: 10 } };
    // Note: different index (re-extraction renumbered) but same label
    expect(isUnproductiveRepeat(history, action, [mkEl(10, 'Tools')])).toBe(true);
  });

  it('blocks same-label back-to-back clicks even when prior click failed', () => {
    const history = [clickStep('Tools', 5, false)];
    const action: AgentAction = { tool: 'click_element', params: { index: 5 } };
    expect(isUnproductiveRepeat(history, action, [mkEl(5, 'Tools')])).toBe(true);
  });

  it('allows two different labels (Assessment → Grades)', () => {
    const history = [clickStep('Assessment', 2, true)];
    const action: AgentAction = { tool: 'click_element', params: { index: 7 } };
    expect(isUnproductiveRepeat(history, action, [mkEl(7, 'Grades')])).toBe(false);
  });

  it('does NOT block A→B→A (oscillation check removed to prevent false positives in wizard flows)', () => {
    // e.g. "Next" (step 0) → "BMCC Resources" (step 1) → "Next" (step 2)
    // Removing A→B→A because wizard flows legitimately repeat the same button label
    // ("Next", "Submit") at different stages with other actions in between.
    const history = [clickStep('Tools', 5, true), clickStep('BMCC Resources', 3, true)];
    const action: AgentAction = { tool: 'click_element', params: { index: 11 } };
    expect(isUnproductiveRepeat(history, action, [mkEl(11, 'Tools')])).toBe(false);
  });

  it('does not block wizard Next→input_text→Next pattern (login form)', () => {
    // Simulates: click "Next" → input_text password → click "Next" again.
    // The second "Next" is a different wizard step; blocking it causes false failure.
    const history = [
      clickStep('Next', 3, true),                                         // step 0: after email
      { tool: 'input_text', params: { index: 4, text: 'password123' }, result: { success: true, message: 'Typed text' } },
    ];
    const action: AgentAction = { tool: 'click_element', params: { index: 3 } }; // "Next" again
    expect(isUnproductiveRepeat(history, action, [mkEl(3, 'Next')])).toBe(false);
  });

  it('is label-based: catches repeat even when index changes between extractions', () => {
    // "Tools" was index 11 last step, now re-extraction renumbered it to index 10
    const history = [clickStep('Tools', 11, true)];
    const action: AgentAction = { tool: 'click_element', params: { index: 10 } };
    expect(isUnproductiveRepeat(history, action, [mkEl(10, 'Tools')])).toBe(true);
  });

  it('does not block non-click tools (search may legitimately run twice)', () => {
    const history = [clickStep('Tools', 5, true)];
    const action: AgentAction = { tool: 'search', params: { index: 1, query: 'grades' } };
    expect(isUnproductiveRepeat(history, action, [mkEl(1, 'Search')])).toBe(false);
  });

  it('returns false when history is empty', () => {
    const action: AgentAction = { tool: 'click_element', params: { index: 1 } };
    expect(isUnproductiveRepeat([], action, [mkEl(1, 'Menu')])).toBe(false);
  });

  it('returns false for single-step history with a different previous label', () => {
    const history = [clickStep('Assessment', 2, true)];
    const action: AgentAction = { tool: 'click_element', params: { index: 5 } };
    expect(isUnproductiveRepeat(history, action, [mkEl(5, 'BMCC Resources')])).toBe(false);
  });

  it('does not fire for A→B→C even if A appeared earlier', () => {
    // Three different labels in sequence — only the last two are checked
    const history = [clickStep('Assessment', 1, true), clickStep('Tools', 2, true)];
    const action: AgentAction = { tool: 'click_element', params: { index: 3 } };
    // "Grades" is new — should not be blocked
    expect(isUnproductiveRepeat(history, action, [mkEl(3, 'Grades')])).toBe(false);
  });

  it('comparison is case-insensitive', () => {
    // "TOOLS" in history, "Tools" as the current target label
    const history = [clickStep('TOOLS', 5, true)];
    const action: AgentAction = { tool: 'click_element', params: { index: 5 } };
    expect(isUnproductiveRepeat(history, action, [mkEl(5, 'Tools')])).toBe(true);
  });
});
