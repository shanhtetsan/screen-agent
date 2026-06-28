import { useEffect, useRef } from 'react';
import { useStore, type ChatMessage } from '../store';

const HISTORY_PREFIX = 'chat_history_';

export function historyKey(tabId: number): string {
  return `${HISTORY_PREFIX}${tabId}`;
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
        saveTabHistory(activeTabIdRef.current, state.messages);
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
