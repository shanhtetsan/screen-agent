/**
 * Integration test for the bug found in the interrupt-during-busy-loop
 * investigation: Input.tsx used to lock down text/mic/send whenever isBusy
 * was true, which meant a wake-phrase self-control command like "Screen
 * Agent stop" could never reach useLoop.ts's submit() at all while a task
 * was running — even though submit()'s own command-interception order
 * (tryVoiceCommand checked before the busy-guard) was already correct.
 *
 * This mounts the REAL useLoop() hook (not a reimplementation of its logic)
 * and calls the REAL submit() function directly, exercising the actual
 * interception chain in useLoop.ts + voiceCommands.ts. It intentionally does
 * NOT go through Input.tsx/mock a DOM click — that gating is covered
 * separately by voiceCommands.test.ts's hasWakePhrase tests and by reading
 * Input.tsx itself. What matters here is that submit() itself, once called
 * with a wake-phrase utterance while busy, correctly cancels the loop instead
 * of being swallowed by the busy-guard — and that an ordinary utterance is
 * NOT allowed to slip through and queue a second task while one is running.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ── chrome stub ───────────────────────────────────────────────────────────────

const mockTTS = { speak: vi.fn(), stop: vi.fn() };
const mockStorage = {
  get: vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
  set: vi.fn((_: unknown, cb?: () => void) => { cb?.(); }),
};
const mockTabsQuery = vi.fn((_query: unknown, cb: (tabs: unknown[]) => void) =>
  cb([{ id: 1, url: 'https://example.com/' }]),
);

vi.stubGlobal('chrome', {
  tts: mockTTS,
  storage: { local: mockStorage },
  tabs: { query: mockTabsQuery, sendMessage: vi.fn(), goBack: vi.fn() },
  runtime: { lastError: null as { message: string } | null },
});

// agent/loop.ts pulls in llm.ts (-> @mlc-ai/web-llm) transitively; mock it the
// same way voiceCommands.test.ts does, so only the call-through of runLoop /
// requestLoopCancel is under test here.
const { mockRunLoop, mockRequestLoopCancel } = vi.hoisted(() => ({
  mockRunLoop: vi.fn(),
  mockRequestLoopCancel: vi.fn(),
}));
vi.mock('../src/agent/loop', () => ({
  runLoop: mockRunLoop,
  requestLoopCancel: mockRequestLoopCancel,
}));

// Import AFTER stubbing chrome / mocking loop
import { useLoop } from '../src/ui/sidepanel/hooks/useLoop';
import { useStore } from '../src/ui/sidepanel/store';

type Submit = (utterance: string, source?: 'voice' | 'text') => Promise<void>;

let root: Root;
let container: HTMLDivElement;
const harness: { submit: Submit | null } = { submit: null };

function Harness(): null {
  const { submit } = useLoop();
  React.useEffect(() => {
    harness.submit = submit;
  }, [submit]);
  return null;
}

function buildRegions() {
  document.body.innerHTML = `
    <div id="announce-region" role="status" aria-live="polite" aria-atomic="true"></div>
    <div id="assertive-region" role="alert" aria-live="assertive" aria-atomic="true"></div>
    <div id="app-root"></div>
  `;
}

beforeEach(async () => {
  vi.clearAllMocks();
  (chrome.runtime as { lastError: { message: string } | null }).lastError = null;
  buildRegions();
  harness.submit = null;

  useStore.setState({
    messages: [],
    loopStatus: 'idle',
    modelStatus: 'ready',
    srMode: false,
    formSession: null,
    traceSteps: [],
    currentPhase: '',
  });

  container = document.getElementById('app-root') as HTMLDivElement;
  await act(async () => {
    root = createRoot(container);
    root.render(React.createElement(Harness));
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
});

describe('a wake-phrase command reaches submit() and cancels the loop while busy', () => {
  for (const busyStatus of ['observing', 'thinking', 'acting'] as const) {
    it(`"Screen Agent stop" cancels the loop instead of being blocked by the busy-guard (loopStatus=${busyStatus})`, async () => {
      useStore.setState({ loopStatus: busyStatus });

      await act(async () => {
        await harness.submit!('Screen Agent stop', 'voice');
      });

      expect(mockRequestLoopCancel).toHaveBeenCalledOnce();
      expect(mockRunLoop).not.toHaveBeenCalled();
    });
  }

  it('"SA stop" (text source) also cancels the loop while busy', async () => {
    useStore.setState({ loopStatus: 'acting' });

    await act(async () => {
      await harness.submit!('SA stop', 'text');
    });

    expect(mockRequestLoopCancel).toHaveBeenCalledOnce();
    expect(mockRunLoop).not.toHaveBeenCalled();
  });
});

describe('a normal task utterance is still blocked while busy — no second task queued', () => {
  for (const busyStatus of ['observing', 'thinking', 'acting'] as const) {
    it(`does not call runLoop or requestLoopCancel for an ordinary utterance (loopStatus=${busyStatus})`, async () => {
      useStore.setState({ loopStatus: busyStatus });

      await act(async () => {
        await harness.submit!('search for wireless headphones', 'text');
      });

      expect(mockRunLoop).not.toHaveBeenCalled();
      expect(mockRequestLoopCancel).not.toHaveBeenCalled();
    });
  }

  it('a wake-phrase-prefixed utterance that is NOT a recognized command is also blocked while busy (falls through to the busy-guard, does not queue)', async () => {
    useStore.setState({ loopStatus: 'thinking' });

    await act(async () => {
      await harness.submit!('Screen Agent, scroll down', 'voice');
    });

    expect(mockRunLoop).not.toHaveBeenCalled();
    expect(mockRequestLoopCancel).not.toHaveBeenCalled();
  });
});
