import { useEffect, useRef } from 'react';
import { useStore, type ChatMessage } from '../store';
import { getDomain } from '../quickActions';

const HISTORY_PREFIX = 'chat_history_';
const META_PREFIX = 'chat_meta_';

export function historyKey(tabId: number): string {
  return `${HISTORY_PREFIX}${tabId}`;
}

function metaKey(tabId: number): string {
  return `${META_PREFIX}${tabId}`;
}

export function saveTabHistory(tabId: number, messages: ChatMessage[]): void {
  chrome.storage.session.set({ [historyKey(tabId)]: messages });
}

export function loadTabHistory(tabId: number): Promise<ChatMessage[]> {
  return new Promise((resolve) => {
    const key = historyKey(tabId);
    chrome.storage.session.get([key], (result) => {
      resolve((result[key] as ChatMessage[] | undefined) ?? []);
    });
  });
}

// ── Per-tab metadata (domain + recency) — additive, for the Chat History screen ──
// Stored under separate keys from the message array itself so the existing
// saveTabHistory/loadTabHistory contract (and its tests) stays untouched.

export interface TabMeta {
  domain: string;
  lastUpdated: number;
}

export function saveTabMeta(tabId: number, domain: string): void {
  chrome.storage.session.set({ [metaKey(tabId)]: { domain, lastUpdated: Date.now() } });
}

export interface TabHistoryEntry {
  tabId: number;
  domain: string;
  lastUpdated: number;
  messages: ChatMessage[];
}

// Reads every stored conversation across all tabs for this browser session,
// joining the messages array with its sibling meta entry. Tabs with messages
// but no meta yet (e.g. saved before this field existed) are skipped, since
// there is no domain to group them by.
export function listAllTabHistories(): Promise<TabHistoryEntry[]> {
  return new Promise((resolve) => {
    chrome.storage.session.get(null, (result) => {
      const entries = result as Record<string, unknown>;
      const metas = new Map<number, TabMeta>();
      for (const [key, value] of Object.entries(entries)) {
        if (key.startsWith(META_PREFIX)) {
          metas.set(Number(key.slice(META_PREFIX.length)), value as TabMeta);
        }
      }
      const out: TabHistoryEntry[] = [];
      for (const [key, value] of Object.entries(entries)) {
        if (!key.startsWith(HISTORY_PREFIX)) continue;
        const tabId = Number(key.slice(HISTORY_PREFIX.length));
        const messages = value as ChatMessage[];
        const meta = metas.get(tabId);
        if (!meta || messages.length === 0) continue;
        out.push({ tabId, domain: meta.domain, lastUpdated: meta.lastUpdated, messages });
      }
      out.sort((a, b) => b.lastUpdated - a.lastUpdated);
      resolve(out);
    });
  });
}

export function clearAllTabHistory(): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.session.get(null, (result) => {
      const keys = Object.keys(result as Record<string, unknown>).filter(
        (k) => k.startsWith(HISTORY_PREFIX) || k.startsWith(META_PREFIX),
      );
      if (keys.length === 0) { resolve(); return; }
      chrome.storage.session.remove(keys, () => resolve());
    });
  });
}

export function useTabHistory(): void {
  const activeTabIdRef = useRef<number | null>(null);

  useEffect(() => {
    // On mount: find the active tab and load its conversation history.
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (tabId === undefined) return;
      activeTabIdRef.current = tabId;
      void loadTabHistory(tabId).then((messages) => {
        if (activeTabIdRef.current !== tabId) return; // tab switched before load resolved
        useStore.getState().setMessages(messages);
        useStore.getState().clearTrace();
      });
    });

    // Persist messages to session storage whenever they change.
    const unsubscribe = useStore.subscribe((state, prev) => {
      if (state.messages !== prev.messages && activeTabIdRef.current !== null) {
        const tabId = activeTabIdRef.current;
        saveTabHistory(tabId, state.messages);
        // Best-effort — record which domain this conversation belongs to so the
        // Chat History screen can group by site. chrome:// / new-tab pages have
        // no meaningful hostname, so getDomain() failures are silently skipped.
        chrome.tabs.get(tabId, (tab) => {
          if (chrome.runtime.lastError || !tab?.url) return;
          try {
            saveTabMeta(tabId, getDomain(tab.url));
          } catch {
            // not a parseable http(s) URL — skip meta for this tab
          }
        });
      }
    });

    // On TAB_SWITCHED: swap in the new tab's conversation history.
    // PAGE_NAVIGATED (SPA route change) is intentionally not handled here —
    // re-extraction is triggered by App.tsx; chat history follows the tab, not the URL.
    const handleMessage = (msg: unknown): void => {
      if (typeof msg !== 'object' || msg === null) return;
      const m = msg as Record<string, unknown>;
      if (m.type === 'TAB_SWITCHED' && typeof m.tabId === 'number') {
        const { tabId } = m as { tabId: number };
        activeTabIdRef.current = tabId;
        void loadTabHistory(tabId).then((messages) => {
          if (activeTabIdRef.current !== tabId) return; // switched again before load resolved
          useStore.getState().setMessages(messages);
          useStore.getState().clearTrace();
        });
      }
    };

    chrome.runtime.onMessage.addListener(handleMessage);

    return () => {
      unsubscribe();
      chrome.runtime.onMessage.removeListener(handleMessage);
    };
  }, []);
}
