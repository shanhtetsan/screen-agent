/**
 * Unit tests for the EmptyState welcome-screen data (Feature: empty state).
 *
 * emptyStateData.ts has no imports and no Chrome/DOM dependencies, so this
 * file needs no stubs. Tests verify that the example groups and keyboard
 * hint satisfy the accessibility and UX requirements.
 *
 * Rendering tests for the React component itself are deferred until
 * @testing-library/react is added to the project.
 */

import { describe, it, expect } from 'vitest';
import { EXAMPLE_GROUPS, KEYBOARD_HINT } from '../src/ui/sidepanel/components/emptyStateData';

// ── EXAMPLE_GROUPS shape ──────────────────────────────────────────────────────

describe('EXAMPLE_GROUPS — structure', () => {
  it('has exactly three groups', () => {
    expect(EXAMPLE_GROUPS).toHaveLength(3);
  });

  it('every group has a non-empty name', () => {
    for (const g of EXAMPLE_GROUPS) {
      expect(g.group.length).toBeGreaterThan(0);
    }
  });

  it('every group has a non-empty headingId (used as the <h3> id)', () => {
    for (const g of EXAMPLE_GROUPS) {
      expect(g.headingId.length).toBeGreaterThan(0);
    }
  });

  it('headingIds are unique (no two groups share the same id)', () => {
    const ids = EXAMPLE_GROUPS.map((g) => g.headingId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every group has at least one command', () => {
    for (const g of EXAMPLE_GROUPS) {
      expect(g.commands.length).toBeGreaterThan(0);
    }
  });
});

// ── EXAMPLE_GROUPS content ────────────────────────────────────────────────────

describe('EXAMPLE_GROUPS — content', () => {
  it('all commands are non-empty strings', () => {
    for (const g of EXAMPLE_GROUPS) {
      for (const cmd of g.commands) {
        expect(typeof cmd).toBe('string');
        expect(cmd.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('commands are unique across all groups (no duplicate examples)', () => {
    const all = EXAMPLE_GROUPS.flatMap((g) => g.commands);
    expect(new Set(all).size).toBe(all.length);
  });

  it('first group covers reading/Q&A commands', () => {
    const first = EXAMPLE_GROUPS[0];
    expect(first.group.toLowerCase()).toContain('read');
    // Must include at least one question about page content
    expect(first.commands.some((c) => c.includes('?'))).toBe(true);
  });

  it('second group covers navigation', () => {
    const second = EXAMPLE_GROUPS[1];
    expect(second.group.toLowerCase()).toMatch(/navig/i);
    expect(second.commands.some((c) => /go to|navig/i.test(c))).toBe(true);
  });

  it('third group covers actions', () => {
    const third = EXAMPLE_GROUPS[2];
    expect(third.group.toLowerCase()).toMatch(/action/i);
    // Covers both click and search
    expect(third.commands.some((c) => /click/i.test(c))).toBe(true);
    expect(third.commands.some((c) => /search/i.test(c))).toBe(true);
  });
});

// ── KEYBOARD_HINT ─────────────────────────────────────────────────────────────

describe('KEYBOARD_HINT', () => {
  it('is a non-empty string', () => {
    expect(typeof KEYBOARD_HINT).toBe('string');
    expect(KEYBOARD_HINT.trim().length).toBeGreaterThan(0);
  });

  it('mentions Alt+Shift+Q (focus text input)', () => {
    expect(KEYBOARD_HINT).toContain('Alt+Shift+Q');
  });

  it('mentions Alt+Shift+M (toggle voice input)', () => {
    expect(KEYBOARD_HINT).toContain('Alt+Shift+M');
  });
});
