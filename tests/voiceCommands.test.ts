/**
 * Unit tests for voiceCommands.ts — pre-LLM self-control commands.
 *
 * Covers: wake-phrase gating (voice requires "Screen Agent"; text also
 * accepts "SA"; bare commands with no wake phrase no longer fire at all),
 * exact-phrase matching after the wake phrase is stripped, rate
 * floor/ceiling clamping, SR-mode toggle idempotence, and the "stop"
 * active-task-vs-idle branch (cancellation is asserted via the mocked
 * requestLoopCancel — the actual loop-exits-cleanly behavior is covered
 * separately in loop.test.ts).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── chrome mock (tts.ts uses chrome.tts; store's toggleSRMode too) ────────────

const mockTTS = { speak: vi.fn(), stop: vi.fn() };
const mockStorage = {
  get: vi.fn((_keys: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
  set: vi.fn((_data: unknown, cb?: () => void) => { cb?.(); }),
};

vi.stubGlobal('chrome', {
  tts: mockTTS,
  storage: { local: mockStorage },
  runtime: { lastError: null as { message: string } | null },
});

// agent/loop.ts pulls in llm.ts (-> @mlc-ai/web-llm) transitively; mock it so
// only requestLoopCancel's call-through is under test here. vi.mock factories
// are hoisted above imports, so the spy must be created via vi.hoisted().
const { mockRequestLoopCancel } = vi.hoisted(() => ({ mockRequestLoopCancel: vi.fn() }));
vi.mock('../src/agent/loop', () => ({
  requestLoopCancel: mockRequestLoopCancel,
}));

// Import AFTER stubbing chrome / mocking loop
import { tryVoiceCommand, hasWakePhrase } from '../src/ui/sidepanel/voiceCommands';
import { useStore } from '../src/ui/sidepanel/store';
import * as tts from '../src/ui/sidepanel/tts';

function resetStore() {
  useStore.setState({
    messages: [],
    loopStatus: 'idle',
    srMode: false,
    ttsRate: 1.0,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  tts._resetState();
  resetStore();
});

// ── Wake-phrase gating ─────────────────────────────────────────────────────────

describe('wake-phrase gating', () => {
  it('"Screen Agent stop" (voice) matches', () => {
    expect(tryVoiceCommand('Screen Agent stop', 'voice')).toBe(true);
  });

  it('"SA stop" (text) matches', () => {
    expect(tryVoiceCommand('SA stop', 'text')).toBe(true);
  });

  it('"SA stop" (voice) does NOT match — "SA" shorthand is text-only', () => {
    expect(tryVoiceCommand('SA stop', 'voice')).toBe(false);
    expect(mockTTS.stop).not.toHaveBeenCalled();
  });

  it('bare "stop" with no wake phrase does NOT match, from either source', () => {
    expect(tryVoiceCommand('stop', 'voice')).toBe(false);
    expect(tryVoiceCommand('stop', 'text')).toBe(false);
    expect(mockTTS.stop).not.toHaveBeenCalled();
  });

  it('"Screen Agent, can you stop the music on this page" does NOT match (not an exact command)', () => {
    expect(tryVoiceCommand('Screen Agent, can you stop the music on this page', 'voice')).toBe(false);
    expect(mockTTS.stop).not.toHaveBeenCalled();
  });

  it('"Screen Agent stop please" matches — trailing "please" allowed', () => {
    expect(tryVoiceCommand('Screen Agent stop please', 'voice')).toBe(true);
  });

  it('is case-insensitive: "SCREEN AGENT STOP" matches', () => {
    expect(tryVoiceCommand('SCREEN AGENT STOP', 'voice')).toBe(true);
  });

  it('"Screen Agent" (text) is also accepted as a text prefix for a command', () => {
    expect(tryVoiceCommand('Screen Agent stop', 'text')).toBe(true);
  });

  it('allows an optional comma after the wake phrase', () => {
    expect(tryVoiceCommand('Screen Agent, stop', 'voice')).toBe(true);
  });

  it('an ordinary task utterance never matches, even with "agent" or "screen" in it', () => {
    expect(tryVoiceCommand('search for wireless headphones', 'voice')).toBe(false);
    expect(tryVoiceCommand('click the submit button', 'voice')).toBe(false);
    expect(tryVoiceCommand('what is this page about', 'voice')).toBe(false);
    expect(tryVoiceCommand('take a screenshot of this screen', 'voice')).toBe(false);
  });

  it('"SA" alone, or "SA" not followed by a known command, falls through', () => {
    expect(tryVoiceCommand('SA', 'text')).toBe(false);
    expect(tryVoiceCommand('SA please help me fill out this form', 'text')).toBe(false);
  });
});

// ── hasWakePhrase — the permissive predicate Input.tsx uses to decide what's
// allowed through while the loop is busy (see Input.tsx / interruptDuringBusyLoop
// test). It only checks for a wake phrase, not a recognized command — the
// unrecognized-but-prefixed case is deliberately let through here because
// tryVoiceCommand/useLoop's busy-guard still catch it downstream. ─────────────

describe('hasWakePhrase', () => {
  it('true for a real self-control command with the wake phrase', () => {
    expect(hasWakePhrase('Screen Agent stop', 'voice')).toBe(true);
    expect(hasWakePhrase('SA stop', 'text')).toBe(true);
  });

  it('true even for a wake-phrase-prefixed utterance that is not a known command', () => {
    // tryVoiceCommand would return false for this (not an exact command
    // match) — hasWakePhrase only checks for the wake phrase itself.
    expect(hasWakePhrase('Screen Agent, scroll down', 'voice')).toBe(true);
  });

  it('false with no wake phrase at all', () => {
    expect(hasWakePhrase('stop', 'voice')).toBe(false);
    expect(hasWakePhrase('search for wireless headphones', 'text')).toBe(false);
  });

  it('"SA" prefix is false from voice (text-only shorthand)', () => {
    expect(hasWakePhrase('SA stop', 'voice')).toBe(false);
  });
});

// ── "stop" semantics: idle vs active task ─────────────────────────────────────

describe('stop — idle (no active task)', () => {
  it('stops TTS and announces "Stopped." without cancelling the loop', () => {
    tts.speak('hello');
    expect(tryVoiceCommand('Screen Agent stop', 'voice')).toBe(true);

    expect(mockRequestLoopCancel).not.toHaveBeenCalled();
    expect(mockTTS.speak).toHaveBeenCalledWith('Stopped.', expect.any(Object));
  });
});

describe('stop — active task running', () => {
  it('stops TTS immediately and requests loop cancellation instead of announcing directly', () => {
    useStore.setState({ loopStatus: 'thinking' });
    tts.speak('some in-progress narration');
    vi.clearAllMocks();

    expect(tryVoiceCommand('Screen Agent stop', 'voice')).toBe(true);

    expect(mockRequestLoopCancel).toHaveBeenCalledOnce();
    // No "Stopped." announcement here — useLoop.ts announces it once the
    // cancelled loop actually exits, avoiding a double announcement.
    expect(mockTTS.speak).not.toHaveBeenCalled();
  });
});

describe('"stop speaking" is a synonym for stop', () => {
  it('fires the same as "stop"', () => {
    expect(tryVoiceCommand('Screen Agent stop speaking', 'voice')).toBe(true);
  });
});

// ── quiet / mute — silence only, task continues ───────────────────────────────

describe('quiet / stop talking / mute', () => {
  it('stops TTS but does not touch the loop', () => {
    useStore.setState({ loopStatus: 'acting' });
    tts.speak('narration');
    vi.clearAllMocks();

    expect(tryVoiceCommand('Screen Agent quiet', 'voice')).toBe(true);

    expect(mockRequestLoopCancel).not.toHaveBeenCalled();
    expect(mockTTS.speak).not.toHaveBeenCalled(); // silence is the confirmation
  });

  it('"stop talking" and "mute" are synonyms', () => {
    expect(tryVoiceCommand('Screen Agent stop talking', 'voice')).toBe(true);
    expect(tryVoiceCommand('SA mute', 'text')).toBe(true);
  });
});

// ── pause / resume ─────────────────────────────────────────────────────────────

describe('pause / continue / resume', () => {
  it('pause pauses active speech', () => {
    tts.speak('hello');
    expect(tryVoiceCommand('Screen Agent pause', 'voice')).toBe(true);
    expect(tts.isPaused()).toBe(true);
  });

  it('continue resumes paused speech', () => {
    tts.speak('hello');
    tts.pause();
    expect(tryVoiceCommand('Screen Agent continue', 'voice')).toBe(true);
    expect(tts.isPaused()).toBe(false);
  });

  it('resume is a synonym for continue', () => {
    tts.speak('hello');
    tts.pause();
    expect(tryVoiceCommand('SA resume', 'text')).toBe(true);
    expect(tts.isPaused()).toBe(false);
  });
});

// ── rate commands: floor/ceiling clamps ───────────────────────────────────────

describe('slower / faster — clamping', () => {
  it('slower decreases rate by 0.2', () => {
    useStore.setState({ ttsRate: 1.0 });
    expect(tryVoiceCommand('Screen Agent slower', 'voice')).toBe(true);
    expect(useStore.getState().ttsRate).toBeCloseTo(0.8);
  });

  it('faster increases rate by 0.2', () => {
    useStore.setState({ ttsRate: 1.0 });
    expect(tryVoiceCommand('Screen Agent faster', 'voice')).toBe(true);
    expect(useStore.getState().ttsRate).toBeCloseTo(1.2);
  });

  it('slower floors at 0.5', () => {
    useStore.setState({ ttsRate: 0.6 });
    tryVoiceCommand('Screen Agent slow down', 'voice');
    expect(useStore.getState().ttsRate).toBeCloseTo(0.5);
    tryVoiceCommand('Screen Agent slower', 'voice'); // already at floor
    expect(useStore.getState().ttsRate).toBeCloseTo(0.5);
  });

  it('faster ceilings at 2.0', () => {
    useStore.setState({ ttsRate: 1.9 });
    tryVoiceCommand('Screen Agent speed up', 'voice');
    expect(useStore.getState().ttsRate).toBeCloseTo(2.0);
    tryVoiceCommand('Screen Agent faster', 'voice'); // already at ceiling
    expect(useStore.getState().ttsRate).toBeCloseTo(2.0);
  });

  it('normal speed resets to 1.0', () => {
    useStore.setState({ ttsRate: 1.8 });
    expect(tryVoiceCommand('SA normal speed', 'text')).toBe(true);
    expect(useStore.getState().ttsRate).toBe(1.0);
  });
});

// ── rate-change confirmation: non-interrupting ────────────────────────────────

describe('rate-change confirmation is state-aware', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="announce-region"></div><div id="assertive-region"></div>';
  });

  it('announces via writePolite ONLY (no tts.speak) when speech is already in progress', async () => {
    useStore.setState({ ttsRate: 1.0 });
    tts.speak('a long response that is currently playing');
    vi.clearAllMocks(); // clear the speak() call above; only the command's effect matters now

    expect(tryVoiceCommand('Screen Agent faster', 'voice')).toBe(true);

    // Must not interrupt what's playing.
    expect(mockTTS.speak).not.toHaveBeenCalled();
    expect(mockTTS.stop).not.toHaveBeenCalled();

    await new Promise((r) => setTimeout(r, 60)); // writePolite's internal setTimeout
    expect(document.getElementById('announce-region')?.textContent).toBe('Speed 1.2');
  });

  it('announces via BOTH writePolite and tts.speak when nothing is currently speaking', () => {
    useStore.setState({ ttsRate: 1.0 });

    expect(tryVoiceCommand('Screen Agent faster', 'voice')).toBe(true);

    expect(mockTTS.speak).toHaveBeenCalledWith('Speed 1.2', expect.anything());
  });

  it('applies the same state-aware rule to "normal speed"', () => {
    useStore.setState({ ttsRate: 1.8 });
    tts.speak('in progress');
    vi.clearAllMocks();

    expect(tryVoiceCommand('Screen Agent normal speed', 'voice')).toBe(true);

    expect(mockTTS.speak).not.toHaveBeenCalled();
    expect(useStore.getState().ttsRate).toBe(1.0);
  });
});

// ── screen reader mode toggle — idempotent ────────────────────────────────────

describe('screen reader mode on/off — idempotent', () => {
  it('turns SR mode on when off', () => {
    useStore.setState({ srMode: false });
    expect(tryVoiceCommand('Screen Agent turn on screen reader mode', 'voice')).toBe(true);
    expect(useStore.getState().srMode).toBe(true);
  });

  it('asking to turn on when already on does not toggle again', () => {
    useStore.setState({ srMode: true });
    expect(tryVoiceCommand('Screen Agent screen reader mode on', 'voice')).toBe(true);
    expect(useStore.getState().srMode).toBe(true); // still on, not flipped off
  });

  it('turns SR mode off when on', () => {
    useStore.setState({ srMode: true });
    expect(tryVoiceCommand('Screen Agent turn off screen reader mode', 'voice')).toBe(true);
    expect(useStore.getState().srMode).toBe(false);
  });

  it('asking to turn off when already off does not toggle again', () => {
    useStore.setState({ srMode: false });
    expect(tryVoiceCommand('SA disable screen reader mode', 'text')).toBe(true);
    expect(useStore.getState().srMode).toBe(false); // still off, not flipped on
  });
});

// ── repeat ─────────────────────────────────────────────────────────────────────

describe('repeat', () => {
  it('re-speaks the last assistant message', () => {
    useStore.setState({
      messages: [
        { id: '1', role: 'user', text: 'search for headphones' },
        { id: '2', role: 'assistant', text: 'Searched for "headphones".' },
      ],
    });
    expect(tryVoiceCommand('Screen Agent repeat', 'voice')).toBe(true);
    expect(mockTTS.speak).toHaveBeenCalledWith(
      'Searched for "headphones".',
      expect.any(Object),
    );
  });

  it('"say that again" and "repeat that" are synonyms', () => {
    useStore.setState({
      messages: [{ id: '1', role: 'assistant', text: 'Done.' }],
    });
    expect(tryVoiceCommand('Screen Agent say that again', 'voice')).toBe(true);
    expect(tryVoiceCommand('SA repeat that', 'text')).toBe(true);
  });

  it('announces there is nothing to repeat when no assistant message exists yet', () => {
    useStore.setState({ messages: [] });
    expect(tryVoiceCommand('Screen Agent repeat', 'voice')).toBe(true);
    expect(mockTTS.speak).toHaveBeenCalledWith(
      "There's nothing to repeat yet.",
      expect.any(Object),
    );
  });

  // Regression: "repeat" must re-speak the last REAL assistant response, not
  // a confirmation card (guided-form-offer / submit-confirm / save-prompt)
  // that happens to be the most recent entry in the message list. These
  // cards are stored under distinct `role` values (never 'assistant'), so
  // the existing `messages.find(m => m.role === 'assistant')` filter already
  // excludes them — this test guards that behavior against regression.
  it('skips guided-form-offer / submit-confirm / save-prompt cards and repeats the last real response', () => {
    useStore.setState({
      messages: [
        { id: '1', role: 'user', text: 'fill the signup form' },
        { id: '2', role: 'assistant', text: 'Filled the email field.' },
        {
          id: '3',
          role: 'guided-form-offer',
          text: 'This looks like a form with 2 fields. Want me to walk through it?',
          guidedFormOffer: { fields: [], fallbackMessage: '' },
        },
        {
          id: '4',
          role: 'submit-confirm',
          text: "Ready to submit. Should I click 'Sign up'?",
          submitConfirm: { candidateLabel: 'Sign up' },
        },
        {
          id: '5',
          role: 'save-prompt',
          text: 'Save "fill the signup form" as a quick action?',
          savePrompt: { domain: 'example.com', phrase: 'fill the signup form' },
        },
      ],
    });

    expect(tryVoiceCommand('Screen Agent repeat', 'voice')).toBe(true);

    expect(mockTTS.speak).toHaveBeenCalledWith('Filled the email field.', expect.any(Object));
    expect(mockTTS.speak).not.toHaveBeenCalledWith(
      expect.stringContaining('Want me to walk through'),
      expect.anything(),
    );
    expect(mockTTS.speak).not.toHaveBeenCalledWith(
      expect.stringContaining('Ready to submit'),
      expect.anything(),
    );
    expect(mockTTS.speak).not.toHaveBeenCalledWith(
      expect.stringContaining('Save "fill the signup form"'),
      expect.anything(),
    );
  });

  // Regression: the exact transcript-variance case found during investigation
  // (Part 3) — Chrome's Web Speech API auto-inserts punctuation based on
  // speech cadence, and a natural pause after "Screen Agent" before a
  // less-rehearsed word like "repeat" commonly yields a transcript with a
  // period (or ellipsis) where a comma or plain space was expected. Before
  // the fix, stripWakePhrase's comma-only separator failed to match any of
  // these, silently sending the raw utterance through to the LLM instead.
  it('matches even when the ASR transcript inserts a period/ellipsis after the wake phrase', () => {
    useStore.setState({
      messages: [{ id: '1', role: 'assistant', text: 'Done.' }],
    });

    expect(tryVoiceCommand('Screen Agent. Repeat.', 'voice')).toBe(true);
    expect(tryVoiceCommand('Screen Agent... repeat', 'voice')).toBe(true);
    expect(mockTTS.speak).toHaveBeenCalledWith('Done.', expect.any(Object));
  });

  it('a punctuation-separated wake phrase still only fires on an exact command match, not a real page task', () => {
    useStore.setState({ messages: [] });
    // "Screen agent. can you scroll down" must NOT be treated as a command —
    // the loosened separator only affects matching the wake phrase itself.
    expect(tryVoiceCommand('Screen agent. can you scroll down', 'voice')).toBe(false);
  });
});
