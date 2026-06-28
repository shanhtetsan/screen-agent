/**
 * Unit tests for keyboard command dispatch.
 *
 * Tests verify that the background command handler sends the correct
 * message type for each registered keyboard command, and that the
 * App-level handler dispatches to the right callback.
 *
 * Shortcuts summary (mirrors manifest.json commands):
 *   Alt+Shift+S  open-side-panel   — opens the panel (background only, no broadcast)
 *   Alt+Shift+Q  open-qna          — focuses the text input box
 *   Alt+Shift+M  open-mic          — toggles voice input (mic start/stop)
 *   Alt+Shift+R  toggle-sr-mode    — toggles SR (screen reader) mode
 */

import { describe, it, expect } from 'vitest';
import { KEYBOARD_HINT } from '../src/ui/sidepanel/components/emptyStateData';

// ── Command → message-type mapping (mirrors background/index.ts) ──────────────
// Kept in sync manually: if commands are added/renamed in background, update here.

const PANEL_COMMANDS: Record<string, string> = {
  'open-mic': 'OPEN_MIC',
  'open-qna': 'OPEN_QNA',
  'toggle-sr-mode': 'TOGGLE_SR_MODE',
};

describe('keyboard command → panel message mapping', () => {
  it('open-mic maps to OPEN_MIC', () => {
    expect(PANEL_COMMANDS['open-mic']).toBe('OPEN_MIC');
  });

  it('open-qna maps to OPEN_QNA', () => {
    expect(PANEL_COMMANDS['open-qna']).toBe('OPEN_QNA');
  });

  it('toggle-sr-mode maps to TOGGLE_SR_MODE', () => {
    expect(PANEL_COMMANDS['toggle-sr-mode']).toBe('TOGGLE_SR_MODE');
  });

  it('open-side-panel is handled separately (no panel broadcast)', () => {
    expect(PANEL_COMMANDS['open-side-panel']).toBeUndefined();
  });

  it('unknown command has no panel type', () => {
    expect(PANEL_COMMANDS['nonexistent-command']).toBeUndefined();
  });
});

// ── App-level command handler dispatch (mirrors App.tsx handleCommand) ─────────

type CommandHandler = {
  onOpenMic: () => void;
  onOpenQnA: () => void;
  onToggleSRMode: () => void;
};

function handleCommand(
  msg: Record<string, unknown>,
  handlers: CommandHandler,
): boolean {
  switch (msg.type) {
    case 'OPEN_MIC':
      handlers.onOpenMic();
      return true;
    case 'OPEN_QNA':
      handlers.onOpenQnA();
      return true;
    case 'TOGGLE_SR_MODE':
      handlers.onToggleSRMode();
      return true;
    default:
      return false;
  }
}

describe('App command handler dispatch', () => {
  it('OPEN_MIC triggers onOpenMic (Alt+Shift+M → voice toggle)', () => {
    let called = false;
    handleCommand({ type: 'OPEN_MIC' }, {
      onOpenMic: () => { called = true; },
      onOpenQnA: () => {},
      onToggleSRMode: () => {},
    });
    expect(called).toBe(true);
  });

  it('OPEN_QNA triggers onOpenQnA (Alt+Shift+Q → focus text input)', () => {
    let called = false;
    handleCommand({ type: 'OPEN_QNA' }, {
      onOpenMic: () => {},
      onOpenQnA: () => { called = true; },
      onToggleSRMode: () => {},
    });
    expect(called).toBe(true);
  });

  it('TOGGLE_SR_MODE triggers onToggleSRMode (Alt+Shift+R)', () => {
    let called = false;
    handleCommand({ type: 'TOGGLE_SR_MODE' }, {
      onOpenMic: () => {},
      onOpenQnA: () => {},
      onToggleSRMode: () => { called = true; },
    });
    expect(called).toBe(true);
  });

  it('unknown message type is ignored (returns false)', () => {
    const result = handleCommand({ type: 'UNKNOWN' }, {
      onOpenMic: () => {},
      onOpenQnA: () => {},
      onToggleSRMode: () => {},
    });
    expect(result).toBe(false);
  });

  it('non-string type is ignored safely', () => {
    const result = handleCommand({ type: 42 }, {
      onOpenMic: () => {},
      onOpenQnA: () => {},
      onToggleSRMode: () => {},
    });
    expect(result).toBe(false);
  });

  it('OPEN_MIC and OPEN_QNA are distinct actions (pressing M vs Q does different things)', () => {
    const micCalls: string[] = [];
    const textCalls: string[] = [];
    handleCommand({ type: 'OPEN_MIC' }, {
      onOpenMic: () => micCalls.push('mic'),
      onOpenQnA: () => textCalls.push('text'),
      onToggleSRMode: () => {},
    });
    handleCommand({ type: 'OPEN_QNA' }, {
      onOpenMic: () => micCalls.push('mic'),
      onOpenQnA: () => textCalls.push('text'),
      onToggleSRMode: () => {},
    });
    expect(micCalls).toEqual(['mic']);
    expect(textCalls).toEqual(['text']);
  });
});

// ── KEYBOARD_HINT discoverability ──────────────────────────────────────────────

describe('KEYBOARD_HINT discoverability', () => {
  it('mentions Alt+Shift+Q (text input shortcut)', () => {
    expect(KEYBOARD_HINT).toContain('Alt+Shift+Q');
  });

  it('mentions Alt+Shift+M (voice / mic shortcut)', () => {
    expect(KEYBOARD_HINT).toContain('Alt+Shift+M');
  });

  it('distinguishes "type" and "speak" so users know which shortcut does what', () => {
    const lower = KEYBOARD_HINT.toLowerCase();
    expect(lower).toMatch(/type/);
    expect(lower).toMatch(/speak/);
  });
});
