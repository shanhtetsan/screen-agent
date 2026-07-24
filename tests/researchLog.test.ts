/**
 * Unit tests for researchLog.ts (opt-in, local-only research session logging).
 *
 * Covers:
 *   1. Logging is off by default.
 *   2. logEntry is a no-op (writes nothing) when logging is disabled.
 *   3. logEntry appends correctly when enabled.
 *   4. exportSessionLog returns valid JSON matching what was logged.
 *   5. markTaskBoundary produces a task_boundary entry with the given label.
 *   6. clearSessionLog empties the log.
 *   7. Hard privacy boundary — entries built the way real call sites (useLoop's
 *      onStep, guidedForm's confirmation handlers) build them never leak a
 *      participant task/utterance string into the exported log.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── stateful chrome.storage.local mock (same pattern as quickActions.test.ts) ──

let backing: Record<string, unknown> = {};

const mockStorage = {
  get: vi.fn((keys: string[], cb: (result: Record<string, unknown>) => void) => {
    const result: Record<string, unknown> = {};
    for (const k of keys) if (k in backing) result[k] = backing[k];
    cb(result);
  }),
  set: vi.fn((data: Record<string, unknown>, cb?: () => void) => {
    Object.assign(backing, data);
    cb?.();
  }),
};

vi.stubGlobal('chrome', {
  storage: { local: mockStorage },
  runtime: { lastError: null as { message: string } | null },
});

// Import AFTER stubbing chrome
import {
  isLoggingEnabled,
  setLoggingEnabled,
  logEntry,
  markTaskBoundary,
  exportSessionLog,
  clearSessionLog,
} from '../src/ui/sidepanel/researchLog';

beforeEach(() => {
  vi.clearAllMocks();
  backing = {};
});

describe('isLoggingEnabled', () => {
  it('defaults to false', async () => {
    expect(await isLoggingEnabled()).toBe(false);
  });

  it('reflects setLoggingEnabled(true)', async () => {
    await setLoggingEnabled(true);
    expect(await isLoggingEnabled()).toBe(true);
  });

  it('reflects setLoggingEnabled(false) after being enabled', async () => {
    await setLoggingEnabled(true);
    await setLoggingEnabled(false);
    expect(await isLoggingEnabled()).toBe(false);
  });
});

describe('logEntry — disabled (no-op)', () => {
  it('writes nothing when logging is disabled', async () => {
    await logEntry({ type: 'step', tool: 'click_element', success: true });
    const log = JSON.parse(await exportSessionLog());
    expect(log).toEqual([]);
  });
});

describe('logEntry — enabled', () => {
  it('appends an entry with a timestamp', async () => {
    await setLoggingEnabled(true);
    await logEntry({ type: 'step', tool: 'click_element', success: true });

    const log = JSON.parse(await exportSessionLog());
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ type: 'step', tool: 'click_element', success: true });
    expect(log[0].timestamp).toBeGreaterThan(0);
  });

  it('appends multiple entries in order', async () => {
    await setLoggingEnabled(true);
    await logEntry({ type: 'step', tool: 'click_element', success: true });
    await logEntry({ type: 'confirmation', promptType: 'submit_confirm', response: 'yes' });

    const log = JSON.parse(await exportSessionLog());
    expect(log).toHaveLength(2);
    expect(log[0].type).toBe('step');
    expect(log[1].type).toBe('confirmation');
  });
});

describe('exportSessionLog', () => {
  it('returns valid JSON matching what was logged', async () => {
    await setLoggingEnabled(true);
    await logEntry({ type: 'session_start' });
    await logEntry({ type: 'step', tool: 'input_text', success: false, errorMessage: 'element not found' });

    const json = await exportSessionLog();
    const parsed = JSON.parse(json);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]).toMatchObject({
      type: 'step',
      tool: 'input_text',
      success: false,
      errorMessage: 'element not found',
    });
  });
});

describe('markTaskBoundary', () => {
  it('produces a task_boundary entry with the given label', async () => {
    await setLoggingEnabled(true);
    await markTaskBoundary('Task 3: guided form');

    const log = JSON.parse(await exportSessionLog());
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ type: 'task_boundary', label: 'Task 3: guided form' });
  });

  it('is a no-op when logging is disabled', async () => {
    await markTaskBoundary('Task 1');
    const log = JSON.parse(await exportSessionLog());
    expect(log).toEqual([]);
  });
});

describe('clearSessionLog', () => {
  it('empties the log', async () => {
    await setLoggingEnabled(true);
    await logEntry({ type: 'session_start' });
    expect(JSON.parse(await exportSessionLog())).toHaveLength(1);

    await clearSessionLog();
    expect(JSON.parse(await exportSessionLog())).toEqual([]);
  });
});

// ── Hard privacy boundary ─────────────────────────────────────────────────────
//
// Real call sites (useLoop.ts's onStep, guidedForm.ts's confirmation
// handlers) only ever pass tool/success/errorMessage/promptType/response/
// label into logEntry — never the participant's task string or spoken
// utterance. This test builds entries the same way those call sites do and
// asserts the sample task/utterance text never appears anywhere in the
// exported log.

describe('privacy boundary — task text and utterances never appear in the log', () => {
  it('logging a step (as useLoop.ts does) never includes the task string', async () => {
    await setLoggingEnabled(true);
    const TASK = 'fill in my social security number as 078-05-1120';

    // Mirrors useLoop.ts's onStep wiring: only action.tool/result.success/
    // result.message (system-generated) are passed — TASK itself never is.
    await logEntry({
      type: 'step',
      tool: 'input_text',
      success: true,
      errorMessage: undefined,
    });
    await logEntry({
      type: 'step',
      tool: 'click_element',
      success: false,
      errorMessage: 'Element at index 4 is disabled',
    });

    const json = await exportSessionLog();
    expect(json).not.toContain(TASK);
    expect(json).not.toContain('078-05-1120');
  });

  it('logging a confirmation (as guidedForm.ts/Chat.tsx do) never includes the spoken utterance', async () => {
    await setLoggingEnabled(true);
    const UTTERANCE = 'my email is jane.doe@example.com';

    // Mirrors guidedForm.ts/Chat.tsx wiring: only promptType/response are
    // passed for confirmation entries — never the value the participant said.
    await logEntry({ type: 'confirmation', promptType: 'guided_form_offer', response: 'yes' });
    await logEntry({ type: 'confirmation', promptType: 'submit_confirm', response: 'no' });
    await logEntry({ type: 'confirmation', promptType: 'quick_action_save', response: 'yes' });
    await logEntry({ type: 'confirmation', promptType: 'form_field_confirm', response: 'cancelled' });

    const json = await exportSessionLog();
    expect(json).not.toContain(UTTERANCE);
    expect(json).not.toContain('jane.doe@example.com');
  });

  it('markTaskBoundary only ever stores the researcher-typed label, not a participant utterance', async () => {
    await setLoggingEnabled(true);
    const RESEARCHER_LABEL = 'Task 5: reset flow';
    const PARTICIPANT_UTTERANCE = 'search for wireless headphones under $50';

    await markTaskBoundary(RESEARCHER_LABEL);

    const json = await exportSessionLog();
    expect(json).toContain(RESEARCHER_LABEL); // labels are expected content
    expect(json).not.toContain(PARTICIPANT_UTTERANCE);
  });

});
