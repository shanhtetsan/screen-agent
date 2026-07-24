// Small shared helpers for one-off Chrome tab messaging from the UI layer
// (side panel), outside the ReAct loop. Mirrors the tab-resolution pattern in
// agent/loop.ts (lastFocusedWindow: true — side panel isn't part of
// currentWindow, so active tabs can otherwise be missed) so go-back and
// guided-form-filling behave consistently with the loop's own tab handling.

export function getActiveTabId(): Promise<number> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
      const id = tabs[0]?.id;
      if (id === undefined) {
        reject(new Error('No active web page tab found'));
      } else {
        resolve(id);
      }
    });
  });
}

export function sendToTab<T>(tabId: number, message: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response: unknown) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError?.message ?? 'Chrome runtime error'));
      } else {
        resolve(response as T);
      }
    });
  });
}
