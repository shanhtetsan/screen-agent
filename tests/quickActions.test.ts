/**
 * Unit tests for quickActions.ts (Feature: per-domain saved quick actions).
 *
 * chrome.storage.local mock is stateful (backed by an in-memory object) so
 * read-modify-write sequences (save → get → delete) behave like the real API.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── stateful chrome.storage.local mock ────────────────────────────────────────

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
  getDomain,
  getQuickActions,
  listAllQuickActions,
  saveQuickAction,
  deleteQuickAction,
  touchQuickAction,
  clearAllQuickActions,
} from '../src/ui/sidepanel/quickActions';

beforeEach(() => {
  vi.clearAllMocks();
  backing = {};
});

describe('getDomain', () => {
  it('extracts the hostname from a URL', () => {
    expect(getDomain('https://www.amazon.com/s?k=headphones')).toBe('www.amazon.com');
  });

  it('handles URLs with ports', () => {
    expect(getDomain('http://localhost:3000/foo')).toBe('localhost');
  });
});

describe('saveQuickAction / getQuickActions', () => {
  it('returns an empty list for a domain with nothing saved', async () => {
    expect(await getQuickActions('example.com')).toEqual([]);
  });

  it('saves and retrieves an action scoped to its domain', async () => {
    await saveQuickAction('example.com', 'search for wireless headphones');
    const actions = await getQuickActions('example.com');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      domain: 'example.com',
      phrase: 'search for wireless headphones',
    });
    expect(actions[0].id).toBeTruthy();
    expect(actions[0].createdAt).toBeGreaterThan(0);
    expect(actions[0].lastUsedAt).toBe(actions[0].createdAt);
  });

  it('does not leak actions saved for a different domain', async () => {
    await saveQuickAction('example.com', 'search for headphones');
    await saveQuickAction('other.com', 'click submit');
    expect(await getQuickActions('example.com')).toHaveLength(1);
    expect(await getQuickActions('other.com')).toHaveLength(1);
  });

  it('sorts by most recently used first', async () => {
    await saveQuickAction('example.com', 'first');
    await new Promise((r) => setTimeout(r, 5));
    await saveQuickAction('example.com', 'second');
    const [a, b] = await getQuickActions('example.com');
    expect(a.phrase).toBe('second');
    expect(b.phrase).toBe('first');
  });
});

describe('listAllQuickActions', () => {
  it('returns actions across every domain', async () => {
    await saveQuickAction('example.com', 'a');
    await saveQuickAction('other.com', 'b');
    const all = await listAllQuickActions();
    expect(all).toHaveLength(2);
    expect(all.map((a) => a.domain).sort()).toEqual(['example.com', 'other.com']);
  });
});

describe('deleteQuickAction', () => {
  it('removes only the targeted action', async () => {
    await saveQuickAction('example.com', 'a');
    await saveQuickAction('example.com', 'b');
    const [first] = await getQuickActions('example.com');
    await deleteQuickAction(first.id);
    const remaining = await getQuickActions('example.com');
    expect(remaining).toHaveLength(1);
    expect(remaining[0].phrase).toBe('b');
  });

  it('is a no-op for an unknown id', async () => {
    await saveQuickAction('example.com', 'a');
    await deleteQuickAction('does-not-exist');
    expect(await getQuickActions('example.com')).toHaveLength(1);
  });
});

describe('touchQuickAction', () => {
  it('updates lastUsedAt without changing other fields', async () => {
    await saveQuickAction('example.com', 'a');
    const [action] = await getQuickActions('example.com');
    const originalCreatedAt = action.createdAt;

    await new Promise((r) => setTimeout(r, 5));
    await touchQuickAction(action.id);

    const [updated] = await getQuickActions('example.com');
    expect(updated.id).toBe(action.id);
    expect(updated.createdAt).toBe(originalCreatedAt);
    expect(updated.lastUsedAt).toBeGreaterThanOrEqual(originalCreatedAt);
  });

  it('is a no-op for an unknown id', async () => {
    await saveQuickAction('example.com', 'a');
    await touchQuickAction('does-not-exist');
    expect(await getQuickActions('example.com')).toHaveLength(1);
  });
});

describe('clearAllQuickActions', () => {
  it('removes every saved action across every domain', async () => {
    await saveQuickAction('example.com', 'a');
    await saveQuickAction('other.com', 'b');

    await clearAllQuickActions();

    expect(await getQuickActions('example.com')).toEqual([]);
    expect(await getQuickActions('other.com')).toEqual([]);
    expect(await listAllQuickActions()).toEqual([]);
  });

  it('is a no-op when nothing is saved', async () => {
    await clearAllQuickActions();
    expect(await listAllQuickActions()).toEqual([]);
  });
});
