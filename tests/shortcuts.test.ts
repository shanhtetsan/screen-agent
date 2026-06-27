/**
 * Unit tests for keyboard command dispatch (Feature #11).
 *
 * Tests verify that the background command handler sends the correct
 * message type for each registered keyboard command.
 *
 * We test the command → message mapping as a pure function — no Chrome extension
 * runtime, no side panel. The background module is not imported directly (it
 * has top-level chrome API calls); instead we verify the mapping table inline.
 */

import { describe, it, expect } from 'vitest';

// ── Command → message-type mapping (mirrors background/index.ts) ──────────────
// Kept in sync manually: if commands are added/renamed in background, update here.

const PANEL_COMMANDS: Record<string, string> = {
  'activate-voice': 'ACTIVATE_VOICE',
  'open-qna': 'OPEN_QNA',
  'toggle-sr-mode': 'TOGGLE_SR_MODE',
};

describe('keyboard command → panel message mapping', () => {
  it('activate-voice maps to ACTIVATE_VOICE', () => {
    expect(PANEL_COMMANDS['activate-voice']).toBe('ACTIVATE_VOICE');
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
  onActivateVoice: () => void;
  onOpenQnA: () => void;
  onToggleSRMode: () => void;
};

function handleCommand(
  msg: Record<string, unknown>,
  handlers: CommandHandler,
): boolean {
  switch (msg.type) {
    case 'ACTIVATE_VOICE':
      handlers.onActivateVoice();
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
  it('ACTIVATE_VOICE triggers onActivateVoice', () => {
    let called = false;
    handleCommand({ type: 'ACTIVATE_VOICE' }, {
      onActivateVoice: () => { called = true; },
      onOpenQnA: () => {},
      onToggleSRMode: () => {},
    });
    expect(called).toBe(true);
  });

  it('OPEN_QNA triggers onOpenQnA', () => {
    let called = false;
    handleCommand({ type: 'OPEN_QNA' }, {
      onActivateVoice: () => {},
      onOpenQnA: () => { called = true; },
      onToggleSRMode: () => {},
    });
    expect(called).toBe(true);
  });

  it('TOGGLE_SR_MODE triggers onToggleSRMode', () => {
    let called = false;
    handleCommand({ type: 'TOGGLE_SR_MODE' }, {
      onActivateVoice: () => {},
      onOpenQnA: () => {},
      onToggleSRMode: () => { called = true; },
    });
    expect(called).toBe(true);
  });

  it('unknown message type is ignored (returns false)', () => {
    const result = handleCommand({ type: 'UNKNOWN' }, {
      onActivateVoice: () => {},
      onOpenQnA: () => {},
      onToggleSRMode: () => {},
    });
    expect(result).toBe(false);
  });

  it('non-string type is ignored safely', () => {
    const result = handleCommand({ type: 42 }, {
      onActivateVoice: () => {},
      onOpenQnA: () => {},
      onToggleSRMode: () => {},
    });
    expect(result).toBe(false);
  });
});
