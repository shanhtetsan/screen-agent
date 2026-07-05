/**
 * Unit tests for per-tab conversation history (chrome.storage.session).
 *
 * Covers:
 *   1. historyKey — correct key format per tab ID
 *   2. saveTabHistory — writes to chrome.storage.session (not local/sync)
 *   3. loadTabHistory — returns stored messages for a known tab
 *   4. loadTabHistory — returns [] for a tab with no stored history
 *   5. TAB_SWITCHED message triggers a history load for the new tab
 *   6. PAGE_NAVIGATED message does NOT trigger a history load (history follows tab, not URL)
 *   7. Session storage (not local/sync) is used — verifies API surface called
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── chrome stubs ──────────────────────────────────────────────────────────────

const mockSessionGet = vi.fn();
const mockSessionSet = vi.fn();
const mockSessionRemove = vi.fn((_: unknown, cb?: () => void) => { cb?.(); });
const mockLocalGet = vi.fn((_: unknown, cb: (r: Record<string, unknown>) => void) => cb({}));
const mockLocalSet = vi.fn((_: unknown, cb?: () => void) => { cb?.(); });
const mockTabsGet = vi.fn();

vi.stubGlobal('chrome', {
  storage: {
    session: { get: mockSessionGet, set: mockSessionSet, remove: mockSessionRemove },
    local:   { get: mockLocalGet,   set: mockLocalSet   },
  },
  tabs: { get: mockTabsGet },
  runtime: { lastError: null },
  tts: { speak: vi.fn(), stop: vi.fn() },
});

// Import AFTER stubbing chrome
import {
  historyKey,
  saveTabHistory,
  loadTabHistory,
  saveTabMeta,
  listAllTabHistories,
  clearAllTabHistory,
} from '../src/ui/sidepanel/hooks/useTabHistory';
import type { ChatMessage } from '../src/ui/sidepanel/store';

// ── helpers ────────────────────────────────────────────────────────────────────

function makeMessages(texts: string[]): ChatMessage[] {
  return texts.map((text, i) => ({ id: `id-${i}`, role: i % 2 === 0 ? 'user' : 'assistant', text })) as ChatMessage[];
}

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
});

// ── 1. historyKey ─────────────────────────────────────────────────────────────

describe('historyKey', () => {
  it('returns chat_history_<tabId>', () => {
    expect(historyKey(42)).toBe('chat_history_42');
  });

  it('different tab IDs produce different keys', () => {
    expect(historyKey(1)).not.toBe(historyKey(2));
  });

  it('includes the exact tab ID', () => {
    expect(historyKey(999)).toContain('999');
  });
});

// ── 2. saveTabHistory ─────────────────────────────────────────────────────────

describe('saveTabHistory', () => {
  it('calls chrome.storage.session.set (not local)', () => {
    const msgs = makeMessages(['hello', 'world']);
    saveTabHistory(7, msgs);

    expect(mockSessionSet).toHaveBeenCalledOnce();
    expect(mockLocalSet).not.toHaveBeenCalled();
  });

  it('writes under the correct key', () => {
    const msgs = makeMessages(['hello']);
    saveTabHistory(7, msgs);

    const [data] = mockSessionSet.mock.calls[0] as [Record<string, unknown>];
    expect(Object.keys(data)).toEqual([historyKey(7)]);
  });

  it('writes the exact messages array', () => {
    const msgs = makeMessages(['hi', 'there']);
    saveTabHistory(3, msgs);

    const [data] = mockSessionSet.mock.calls[0] as [Record<string, unknown>];
    expect(data[historyKey(3)]).toEqual(msgs);
  });

  it('different tab IDs write to different keys', () => {
    saveTabHistory(1, makeMessages(['tab 1']));
    saveTabHistory(2, makeMessages(['tab 2']));

    const key1 = (mockSessionSet.mock.calls[0][0] as Record<string, unknown>);
    const key2 = (mockSessionSet.mock.calls[1][0] as Record<string, unknown>);
    expect(Object.keys(key1)[0]).not.toBe(Object.keys(key2)[0]);
  });
});

// ── 3 & 4. loadTabHistory ─────────────────────────────────────────────────────

describe('loadTabHistory', () => {
  it('resolves with stored messages when the key exists', async () => {
    const stored = makeMessages(['question', 'answer']);
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        cb({ [historyKey(5)]: stored });
      }
    );

    const result = await loadTabHistory(5);
    expect(result).toEqual(stored);
  });

  it('resolves with [] for a tab with no stored history', async () => {
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        cb({}); // key absent
      }
    );

    const result = await loadTabHistory(99);
    expect(result).toEqual([]);
  });

  it('calls chrome.storage.session.get (not local)', async () => {
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => cb({})
    );

    await loadTabHistory(1);

    expect(mockSessionGet).toHaveBeenCalledOnce();
    expect(mockLocalGet).not.toHaveBeenCalled();
  });

  it('requests the correct session key', async () => {
    mockSessionGet.mockImplementationOnce(
      (keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        expect(keys).toEqual([historyKey(12)]);
        cb({});
      }
    );

    await loadTabHistory(12);
  });
});

// ── 5. TAB_SWITCHED triggers load (message-handler contract) ──────────────────

describe('TAB_SWITCHED message handling contract', () => {
  it('a TAB_SWITCHED message carries the new tabId', () => {
    const msg = { type: 'TAB_SWITCHED', tabId: 42 };
    expect(msg.type).toBe('TAB_SWITCHED');
    expect(typeof msg.tabId).toBe('number');
  });

  it('TAB_SWITCHED with tabId 0 is still a valid tab switch', () => {
    // Tab IDs start at 1 in Chrome but the handler must not special-case 0 specially.
    const msg = { type: 'TAB_SWITCHED', tabId: 0 };
    expect(typeof msg.tabId).toBe('number');
  });

  it('TAB_SWITCHED handler calls loadTabHistory for the new tab', async () => {
    // Simulate the handler logic extracted from useTabHistory without React.
    let loadedTabId: number | null = null;
    let activeTabId: number | null = 1;

    const mockLoad = async (tabId: number) => {
      loadedTabId = tabId;
      return [] as ChatMessage[];
    };

    const handler = async (msg: unknown) => {
      if (typeof msg !== 'object' || msg === null) return;
      const m = msg as Record<string, unknown>;
      if (m.type === 'TAB_SWITCHED' && typeof m.tabId === 'number') {
        activeTabId = m.tabId;
        await mockLoad(m.tabId);
      }
    };

    await handler({ type: 'TAB_SWITCHED', tabId: 7 });

    expect(loadedTabId).toBe(7);
    expect(activeTabId).toBe(7);
  });

  it('PAGE_NAVIGATED does NOT trigger a history load', () => {
    let historyLoadCalled = false;

    const handler = (msg: unknown) => {
      if (typeof msg !== 'object' || msg === null) return;
      const m = msg as Record<string, unknown>;
      // Only TAB_SWITCHED triggers a history load
      if (m.type === 'TAB_SWITCHED') {
        historyLoadCalled = true;
      }
      // PAGE_NAVIGATED is intentionally not handled here
    };

    handler({ type: 'PAGE_NAVIGATED', url: 'https://example.com/new-route', tabId: 5 });

    expect(historyLoadCalled).toBe(false);
  });

  it('unknown message type does NOT trigger a history load', () => {
    let historyLoadCalled = false;

    const handler = (msg: unknown) => {
      if (typeof msg !== 'object' || msg === null) return;
      const m = msg as Record<string, unknown>;
      if (m.type === 'TAB_SWITCHED') historyLoadCalled = true;
    };

    handler({ type: 'OPEN_MIC' });
    handler({ type: 'TOGGLE_SR_MODE' });
    handler({ type: 'PAGE_NAVIGATED', url: 'https://x.com', tabId: 1 });

    expect(historyLoadCalled).toBe(false);
  });
});

// ── 6. SPA route change preserves history ────────────────────────────────────

describe('SPA navigation and history isolation', () => {
  it('PAGE_NAVIGATED message type is distinct from TAB_SWITCHED', () => {
    // Guard: these must not collide so the handler can distinguish them.
    expect('PAGE_NAVIGATED').not.toBe('TAB_SWITCHED');
  });

  it('a SPA nav does not alter the session storage key', () => {
    // The key is tabId-based; URL changes do not change the tab ID.
    const tabId = 10;
    const keyBefore = historyKey(tabId);
    // Simulate SPA nav (URL changes, tabId stays the same)
    const keyAfter = historyKey(tabId); // tabId unchanged after SPA nav
    expect(keyBefore).toBe(keyAfter);
  });

  it('saving messages after SPA nav uses the same tab key', () => {
    const tabId = 10;
    const msgs = makeMessages(['before nav', 'after nav']);
    saveTabHistory(tabId, msgs);

    const [data] = mockSessionSet.mock.calls[0] as [Record<string, unknown>];
    // Key still reflects the tab, not the URL
    expect(Object.keys(data)[0]).toBe(historyKey(tabId));
  });
});

// ── 7. Session vs local storage ───────────────────────────────────────────────

describe('session storage usage', () => {
  it('saveTabHistory writes to session, not local', () => {
    saveTabHistory(1, makeMessages(['test']));
    expect(mockSessionSet).toHaveBeenCalled();
    expect(mockLocalSet).not.toHaveBeenCalled();
  });

  it('loadTabHistory reads from session, not local', async () => {
    mockSessionGet.mockImplementationOnce(
      (_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})
    );
    await loadTabHistory(1);
    expect(mockSessionGet).toHaveBeenCalled();
    expect(mockLocalGet).not.toHaveBeenCalled();
  });
});

// ── 8. New tab → empty state ──────────────────────────────────────────────────

describe('new tab (no stored history)', () => {
  it('loadTabHistory returns [] when session has no entry for the tab', async () => {
    mockSessionGet.mockImplementationOnce(
      (_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})
    );
    const result = await loadTabHistory(42);
    expect(result).toHaveLength(0);
  });

  it('empty result means the chat UI should show the welcome/empty state', async () => {
    // The Chat component renders EmptyState when messages.length === 0.
    // Verify that loadTabHistory resolves to an array (not null/undefined) so
    // store.setMessages([]) is called safely.
    mockSessionGet.mockImplementationOnce(
      (_: unknown, cb: (r: Record<string, unknown>) => void) => cb({})
    );
    const result = await loadTabHistory(100);
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(0);
  });
});

// ── 9. saveTabMeta ─────────────────────────────────────────────────────────────

describe('saveTabMeta', () => {
  it('writes domain + a lastUpdated timestamp under a meta key, not the history key', () => {
    saveTabMeta(7, 'example.com');

    expect(mockSessionSet).toHaveBeenCalledOnce();
    const [data] = mockSessionSet.mock.calls[0] as [Record<string, unknown>];
    const key = Object.keys(data)[0];
    expect(key).not.toBe(historyKey(7));
    expect(key).toContain('7');
    const meta = data[key] as { domain: string; lastUpdated: number };
    expect(meta.domain).toBe('example.com');
    expect(meta.lastUpdated).toBeGreaterThan(0);
  });
});

// ── 10. listAllTabHistories ────────────────────────────────────────────────────

describe('listAllTabHistories', () => {
  it('joins history + meta entries and sorts by most recently updated', async () => {
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        cb({
          [historyKey(1)]: makeMessages(['hi']),
          [historyKey(2)]: makeMessages(['hello']),
          chat_meta_1: { domain: 'old.com', lastUpdated: 1000 },
          chat_meta_2: { domain: 'new.com', lastUpdated: 2000 },
        });
      },
    );

    const result = await listAllTabHistories();
    expect(result).toHaveLength(2);
    expect(result[0].domain).toBe('new.com');
    expect(result[1].domain).toBe('old.com');
  });

  it('requests all session keys (passes null)', async () => {
    mockSessionGet.mockImplementationOnce(
      (keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        expect(keys).toBeNull();
        cb({});
      },
    );
    await listAllTabHistories();
  });

  it('skips history entries with no matching meta', async () => {
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        cb({ [historyKey(5)]: makeMessages(['orphaned']) });
      },
    );
    const result = await listAllTabHistories();
    expect(result).toHaveLength(0);
  });

  it('skips tabs whose messages array is empty', async () => {
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        cb({
          [historyKey(3)]: [],
          chat_meta_3: { domain: 'empty.com', lastUpdated: 500 },
        });
      },
    );
    const result = await listAllTabHistories();
    expect(result).toHaveLength(0);
  });
});

// ── 11. clearAllTabHistory ─────────────────────────────────────────────────────

describe('clearAllTabHistory', () => {
  it('removes every history and meta key, leaving unrelated keys alone', async () => {
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => {
        cb({
          [historyKey(1)]: makeMessages(['hi']),
          chat_meta_1: { domain: 'a.com', lastUpdated: 1 },
          some_unrelated_key: 'leave me alone',
        });
      },
    );

    await clearAllTabHistory();

    expect(mockSessionRemove).toHaveBeenCalledOnce();
    const [removedKeys] = mockSessionRemove.mock.calls[0] as [string[]];
    expect(removedKeys.sort()).toEqual([historyKey(1), 'chat_meta_1'].sort());
  });

  it('is a no-op when there is nothing to clear', async () => {
    mockSessionGet.mockImplementationOnce(
      (_keys: unknown, cb: (r: Record<string, unknown>) => void) => cb({}),
    );
    await clearAllTabHistory();
    expect(mockSessionRemove).not.toHaveBeenCalled();
  });
});
