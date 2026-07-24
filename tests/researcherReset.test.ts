/**
 * Unit tests for researcherReset.ts ("Reset for new participant" — Part 2).
 *
 * Covers:
 *   1. Reset clears quick actions, chat history, session log, and form session.
 *   2. Reset does NOT clear TTS rate/pitch, SR mode, or the onboarding flag
 *      unless alsoResetOnboarding is passed.
 *   3. alsoResetOnboarding additionally clears the onboarding flag.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── chrome stubs ──────────────────────────────────────────────────────────────

let localBacking: Record<string, unknown> = {};
let sessionBacking: Record<string, unknown> = {};

const mockTTSSpeak = vi.fn();
const mockLocal = {
  get: vi.fn((keys: string[], cb: (r: Record<string, unknown>) => void) => {
    const result: Record<string, unknown> = {};
    for (const k of keys) if (k in localBacking) result[k] = localBacking[k];
    cb(result);
  }),
  set: vi.fn((data: Record<string, unknown>, cb?: () => void) => {
    Object.assign(localBacking, data);
    cb?.();
  }),
};
const mockSession = {
  get: vi.fn((keys: string[] | null, cb: (r: Record<string, unknown>) => void) => {
    if (keys === null) { cb({ ...sessionBacking }); return; }
    const result: Record<string, unknown> = {};
    for (const k of keys) if (k in sessionBacking) result[k] = sessionBacking[k];
    cb(result);
  }),
  set: vi.fn((data: Record<string, unknown>, cb?: () => void) => {
    Object.assign(sessionBacking, data);
    cb?.();
  }),
  remove: vi.fn((keys: string[], cb?: () => void) => {
    for (const k of keys) delete sessionBacking[k];
    cb?.();
  }),
};

vi.stubGlobal('chrome', {
  storage: { local: mockLocal, session: mockSession },
  tts: { speak: mockTTSSpeak, stop: vi.fn() },
  runtime: { lastError: null as { message: string } | null },
});

// Import AFTER stubbing chrome
import { resetForNewParticipant } from '../src/ui/sidepanel/researcherReset';
import { saveQuickAction, listAllQuickActions } from '../src/ui/sidepanel/quickActions';
import { saveTabHistory, saveTabMeta, listAllTabHistories } from '../src/ui/sidepanel/hooks/useTabHistory';
import { setLoggingEnabled, logEntry, exportSessionLog } from '../src/ui/sidepanel/researchLog';
import { saveOnboardingComplete, loadOnboardingComplete } from '../src/ui/sidepanel/onboarding';
import { useStore } from '../src/ui/sidepanel/store';

beforeEach(() => {
  vi.clearAllMocks();
  localBacking = {};
  sessionBacking = {};
  useStore.setState({
    messages: [],
    formSession: null,
    srMode: false,
    ttsRate: 1.3,
  });
});

describe('resetForNewParticipant — clears participant-generated data', () => {
  it('clears quick actions', async () => {
    await saveQuickAction('example.com', 'search for headphones');
    expect(await listAllQuickActions()).toHaveLength(1);

    await resetForNewParticipant();

    expect(await listAllQuickActions()).toHaveLength(0);
  });

  it('clears chat history (storage) and the live message list', async () => {
    saveTabHistory(7, [{ id: '1', role: 'user', text: 'hi' } as never]);
    saveTabMeta(7, 'example.com');
    expect(await listAllTabHistories()).toHaveLength(1);

    useStore.setState({ messages: [{ id: '1', role: 'user', text: 'hi' } as never] });

    await resetForNewParticipant();

    expect(await listAllTabHistories()).toHaveLength(0);
    expect(useStore.getState().messages).toEqual([]);
  });

  it('clears the session log', async () => {
    await setLoggingEnabled(true);
    await logEntry({ type: 'session_start' });
    expect(JSON.parse(await exportSessionLog())).toHaveLength(1);

    await resetForNewParticipant();

    expect(JSON.parse(await exportSessionLog())).toEqual([]);
  });

  it('clears an active form session', async () => {
    useStore.setState({
      formSession: { fields: [], currentFieldIndex: 0, submitCandidate: undefined },
    });

    await resetForNewParticipant();

    expect(useStore.getState().formSession).toBeNull();
  });

  it('announces completion via the polite live region and TTS', async () => {
    document.body.innerHTML = '<div id="announce-region"></div>';

    await resetForNewParticipant();
    await new Promise((r) => setTimeout(r, 60)); // writePolite's internal setTimeout

    expect(document.getElementById('announce-region')?.textContent).toBe(
      'Reset complete. Ready for a new participant.',
    );
    // tts.speak() segments multi-sentence text and speaks the first segment
    // first, auto-chaining to the rest (see tts.ts's Part 2 segmentation);
    // the announce-region assertion above already verifies the full text.
    expect(mockTTSSpeak).toHaveBeenCalledWith(
      'Reset complete.',
      expect.anything(),
    );
  });
});

describe('resetForNewParticipant — leaves preferences alone by default', () => {
  it('does not clear TTS rate', async () => {
    useStore.setState({ ttsRate: 1.8 });

    await resetForNewParticipant();

    expect(useStore.getState().ttsRate).toBe(1.8);
  });

  it('does not clear SR mode', async () => {
    useStore.setState({ srMode: true });

    await resetForNewParticipant();

    expect(useStore.getState().srMode).toBe(true);
  });

  it('does not clear the onboarding-complete flag', async () => {
    saveOnboardingComplete();
    expect(await loadOnboardingComplete()).toBe(true);

    await resetForNewParticipant();

    expect(await loadOnboardingComplete()).toBe(true);
  });
});

describe('resetForNewParticipant — alsoResetOnboarding', () => {
  it('additionally clears the onboarding flag when requested', async () => {
    saveOnboardingComplete();
    expect(await loadOnboardingComplete()).toBe(true);

    await resetForNewParticipant({ alsoResetOnboarding: true });

    expect(await loadOnboardingComplete()).toBe(false);
  });

  it('leaves the onboarding flag alone when not requested', async () => {
    saveOnboardingComplete();

    await resetForNewParticipant({ alsoResetOnboarding: false });

    expect(await loadOnboardingComplete()).toBe(true);
  });
});
