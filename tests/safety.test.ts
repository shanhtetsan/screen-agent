/**
 * Unit tests for the destructive-label gate (Feature #15).
 * All functions are pure — no DOM, no Chrome APIs, no WebLLM.
 */

import { describe, it, expect } from 'vitest';
import {
  findDestructiveWord,
  utteranceNamesWord,
  checkDestructiveGate,
} from '../src/agent/safety';

// ── findDestructiveWord ────────────────────────────────────────────────────────

describe('findDestructiveWord', () => {
  it('detects "delete" as a single-word token', () => {
    expect(findDestructiveWord('Delete')).toBe('delete');
  });

  it('detects "cancel" in a longer label', () => {
    expect(findDestructiveWord('Cancel subscription')).toBe('cancel');
  });

  it('detects "remove" mid-label', () => {
    expect(findDestructiveWord('Remove from list')).toBe('remove');
  });

  it('detects "sign out" as a two-word phrase', () => {
    expect(findDestructiveWord('Sign out of account')).toBe('sign out');
  });

  it('detects "log out"', () => {
    expect(findDestructiveWord('Log out')).toBe('log out');
  });

  it('detects "logout" (single word)', () => {
    expect(findDestructiveWord('Logout')).toBe('logout');
  });

  it('detects "discard" in "Discard changes"', () => {
    expect(findDestructiveWord('Discard changes')).toBe('discard');
  });

  it('does NOT flag "closet" as "close" (token boundary)', () => {
    expect(findDestructiveWord('Open closet')).toBeNull();
  });

  it('does NOT flag "cancellation" as "cancel" (token boundary)', () => {
    expect(findDestructiveWord('View cancellation policy')).toBeNull();
  });

  it('returns null for a safe label', () => {
    expect(findDestructiveWord('Submit form')).toBeNull();
  });

  it('returns null for "Search"', () => {
    expect(findDestructiveWord('Search')).toBeNull();
  });

  it('is case-insensitive', () => {
    expect(findDestructiveWord('DELETE')).toBe('delete');
  });
});

// ── utteranceNamesWord ─────────────────────────────────────────────────────────

describe('utteranceNamesWord', () => {
  it('returns true when utterance contains the exact word', () => {
    expect(utteranceNamesWord('please delete this file', 'delete')).toBe(true);
  });

  it('returns true when utterance contains a two-word phrase', () => {
    expect(utteranceNamesWord('sign out of my account', 'sign out')).toBe(true);
  });

  it('returns false when utterance does not contain the word', () => {
    expect(utteranceNamesWord('open the settings page', 'delete')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(utteranceNamesWord('CANCEL the order', 'cancel')).toBe(true);
  });

  it('does not flag partial matches for single words', () => {
    expect(utteranceNamesWord('view cancellation terms', 'cancel')).toBe(false);
  });
});

// ── checkDestructiveGate ───────────────────────────────────────────────────────

describe('checkDestructiveGate', () => {
  it('blocks click on "Delete" when utterance does not say "delete"', () => {
    const result = checkDestructiveGate('Delete file', 'click the red button');
    expect(result.blocked).toBe(true);
    expect(result.word).toBe('delete');
  });

  it('allows click on "Delete" when utterance explicitly says "delete"', () => {
    const result = checkDestructiveGate('Delete file', 'delete this file');
    expect(result.blocked).toBe(false);
  });

  it('blocks "Sign out" when utterance does not say "sign out"', () => {
    const result = checkDestructiveGate('Sign out', 'click the top right button');
    expect(result.blocked).toBe(true);
    expect(result.word).toBe('sign out');
  });

  it('allows "Sign out" when utterance says "sign out"', () => {
    const result = checkDestructiveGate('Sign out', 'sign out of my account');
    expect(result.blocked).toBe(false);
  });

  it('does not block safe elements', () => {
    const result = checkDestructiveGate('Submit form', 'submit the form');
    expect(result.blocked).toBe(false);
  });

  it('does not block "Search"', () => {
    const result = checkDestructiveGate('Search', 'search for headphones');
    expect(result.blocked).toBe(false);
  });

  it('does not block "Cancel" when utterance explicitly says "cancel"', () => {
    const result = checkDestructiveGate('Cancel order', 'cancel my order');
    expect(result.blocked).toBe(false);
  });

  it('blocks "Remove" when utterance says something unrelated', () => {
    const result = checkDestructiveGate('Remove item', 'click the first item');
    expect(result.blocked).toBe(true);
  });

  it('does not block label with no destructive word regardless of utterance', () => {
    const result = checkDestructiveGate('Confirm', 'confirm my booking');
    expect(result.blocked).toBe(false);
  });
});
