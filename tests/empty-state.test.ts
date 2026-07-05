/**
 * Unit tests for the EmptyState welcome-screen data (Feature: empty state).
 *
 * emptyStateData.ts has no imports and no Chrome/DOM dependencies, so this
 * file needs no stubs.
 *
 * The former EXAMPLE_GROUPS contract (a non-interactive capability-hint list
 * rendered on the chat screen) was removed as part of the main-screen declutter —
 * the Capabilities screen is now the single canonical place that content lives,
 * so those tests were removed deliberately rather than updated to match nothing.
 *
 * Rendering tests for the React component itself are deferred until
 * @testing-library/react is added to the project.
 */

import { describe, it, expect } from 'vitest';
import { KEYBOARD_HINT } from '../src/ui/sidepanel/components/emptyStateData';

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
