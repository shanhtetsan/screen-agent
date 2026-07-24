/**
 * Regression test for the actual Input.tsx bug: the text field, Send button,
 * and mic button used to hard-disable (HTML `disabled` attribute) whenever
 * isBusy was true, which made it impossible to even TYPE "Screen Agent stop"
 * during a task, let alone submit it. This mounts the REAL Input component
 * (not a reimplementation of its gating logic) and drives it via real DOM
 * events, so a regression back to blanket-disabling would fail this test.
 *
 * useLoop() itself is mocked here — its actual command-interception behavior
 * is covered separately and more precisely in interruptDuringBusyLoop.test.ts
 * (which mounts the real hook). This file only asks: given isBusy, does
 * Input.tsx let a wake-phrase utterance reach submit(), and does it still
 * refuse to call submit() for an ordinary utterance?
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.stubGlobal('chrome', {
  tts: { speak: vi.fn(), stop: vi.fn() },
  storage: {
    local: {
      get: vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})),
      set: vi.fn((_: unknown, cb?: () => void) => { cb?.(); }),
    },
  },
  runtime: { lastError: null },
});

const { mockSubmit } = vi.hoisted(() => ({ mockSubmit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/ui/sidepanel/hooks/useLoop', () => ({
  useLoop: () => ({ submit: mockSubmit }),
}));

import Input from '../src/ui/sidepanel/components/Input';
import { useStore } from '../src/ui/sidepanel/store';

let root: Root;
let container: HTMLDivElement;

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function getTextInput(): HTMLInputElement {
  return container.querySelector('#chat-input') as HTMLInputElement;
}
function getSendButton(): HTMLButtonElement {
  return container.querySelector('[aria-label="Send command"]') as HTMLButtonElement;
}
function getMicButton(): HTMLButtonElement {
  return container.querySelector('#btn-voice') as HTMLButtonElement;
}

beforeEach(async () => {
  vi.clearAllMocks();
  document.body.innerHTML = '<div id="app-root"></div>';
  useStore.setState({ loopStatus: 'idle', modelStatus: 'ready', srMode: false });

  container = document.getElementById('app-root') as HTMLDivElement;
  await act(async () => {
    root = createRoot(container);
    root.render(React.createElement(Input));
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
});

describe('Input.tsx while busy (loopStatus=thinking)', () => {
  beforeEach(() => {
    act(() => {
      useStore.setState({ loopStatus: 'thinking' });
    });
  });

  it('the text field itself is NOT hard-disabled — typing must stay possible', () => {
    // This is the core regression check: previously `disabled` was tied to
    // isBusy, which made it impossible to even type the interrupt phrase.
    expect(getTextInput().disabled).toBe(false);
  });

  it('the mic button is NOT disabled — starting a capture must stay possible', () => {
    expect(getMicButton().disabled).toBe(false);
  });

  it('Send stays disabled for ordinary text, and clicking it does not call submit()', async () => {
    const input = getTextInput();
    await act(async () => {
      setNativeInputValue(input, 'search for wireless headphones');
    });

    expect(getSendButton().disabled).toBe(true);

    await act(async () => {
      getSendButton().click();
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('Send becomes enabled for a wake-phrase command, and clicking it calls submit()', async () => {
    const input = getTextInput();
    await act(async () => {
      setNativeInputValue(input, 'Screen Agent stop');
    });

    expect(getSendButton().disabled).toBe(false);

    await act(async () => {
      getSendButton().click();
    });
    expect(mockSubmit).toHaveBeenCalledWith('Screen Agent stop', 'text');
  });

  it('pressing Enter with a wake-phrase command calls submit(), Enter with ordinary text does not', async () => {
    const input = getTextInput();

    await act(async () => {
      setNativeInputValue(input, 'search for shoes');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(mockSubmit).not.toHaveBeenCalled();

    await act(async () => {
      setNativeInputValue(input, 'SA stop');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(mockSubmit).toHaveBeenCalledWith('SA stop', 'text');
  });
});

describe('Input.tsx while idle', () => {
  it('Send is enabled for an ordinary utterance and calls submit() normally', async () => {
    const input = getTextInput();
    await act(async () => {
      setNativeInputValue(input, 'search for wireless headphones');
    });

    expect(getSendButton().disabled).toBe(false);

    await act(async () => {
      getSendButton().click();
    });
    expect(mockSubmit).toHaveBeenCalledWith('search for wireless headphones', 'text');
  });
});

describe('Input.tsx while model is loading', () => {
  beforeEach(() => {
    act(() => {
      useStore.setState({ modelStatus: 'loading' });
    });
  });

  it('the text field IS hard-disabled — nothing can run yet regardless of phrasing', () => {
    expect(getTextInput().disabled).toBe(true);
  });

  it('the mic button IS disabled', () => {
    expect(getMicButton().disabled).toBe(true);
  });
});
