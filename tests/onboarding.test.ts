/**
 * Unit tests for onboarding (Feature: 4-screen intro + capability grid).
 *
 * capabilityData.ts has no imports and no Chrome/DOM dependencies, so it needs no stubs.
 * onboarding.ts wraps chrome.storage.local — tested against a stubbed chrome global,
 * same pattern as tts.test.ts / sr-mode.test.ts.
 *
 * Rendering tests for Onboarding.tsx / CapabilityGrid.tsx are deferred until
 * @testing-library/react is added to the project (see empty-state.test.ts).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CAPABILITIES } from '../src/ui/sidepanel/components/capabilityData';

// ── chrome.storage mock ───────────────────────────────────────────────────────

const mockStorage = {
  get: vi.fn((_keys: unknown, cb: (result: Record<string, unknown>) => void) => cb({})),
  set: vi.fn((_data: unknown, cb?: () => void) => { cb?.(); }),
};

const mockChrome = {
  storage: { local: mockStorage },
  runtime: { lastError: null as { message: string } | null },
};

vi.stubGlobal('chrome', mockChrome);

// Import AFTER stubbing chrome
import { loadOnboardingComplete, saveOnboardingComplete } from '../src/ui/sidepanel/onboarding';

// ── CAPABILITIES shape ────────────────────────────────────────────────────────

describe('CAPABILITIES — structure', () => {
  it('has exactly six capabilities', () => {
    expect(CAPABILITIES).toHaveLength(6);
  });

  it('every capability has a non-empty id, icon, name, and description', () => {
    for (const c of CAPABILITIES) {
      expect(c.id.length).toBeGreaterThan(0);
      expect(c.icon.length).toBeGreaterThan(0);
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.description.length).toBeGreaterThan(0);
    }
  });

  it('ids are unique', () => {
    const ids = CAPABILITIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('names are unique', () => {
    const names = CAPABILITIES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('covers the six documented capabilities', () => {
    const names = CAPABILITIES.map((c) => c.name);
    expect(names).toEqual(['Summarize', 'Fill Forms', 'Navigate', 'Ask', 'Read Aloud', 'Find']);
  });
});

// ── onboarding.ts persistence ─────────────────────────────────────────────────

describe('onboarding persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStorage.get.mockImplementation((_keys: unknown, cb: (result: Record<string, unknown>) => void) => cb({}));
    mockChrome.runtime.lastError = null;
  });

  it('loadOnboardingComplete resolves false when the flag is unset', async () => {
    await expect(loadOnboardingComplete()).resolves.toBe(false);
  });

  it('loadOnboardingComplete resolves true when the flag is set', async () => {
    mockStorage.get.mockImplementation((_keys: unknown, cb: (result: Record<string, unknown>) => void) =>
      cb({ onboarding_complete: true }),
    );
    await expect(loadOnboardingComplete()).resolves.toBe(true);
  });

  it('loadOnboardingComplete resolves false on a chrome.runtime.lastError', async () => {
    mockChrome.runtime.lastError = { message: 'boom' };
    await expect(loadOnboardingComplete()).resolves.toBe(false);
  });

  it('saveOnboardingComplete writes onboarding_complete: true', () => {
    saveOnboardingComplete();
    expect(mockStorage.set).toHaveBeenCalledWith(
      { onboarding_complete: true },
      expect.any(Function),
    );
  });
});
