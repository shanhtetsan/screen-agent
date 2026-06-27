// Background service worker — dumb relay + keyboard command dispatcher.
//
// Rule: no business logic here. The service worker can sleep and wake between
// events without losing state because all state lives in the sidepanel's store.

// ── Toolbar click → open side panel ──────────────────────────────────────────
chrome.action.onClicked.addListener((tab) => {
  if (tab.windowId !== undefined) {
    chrome.sidePanel.open({ windowId: tab.windowId });
  }
});

// ── Keyboard commands → side panel ───────────────────────────────────────────
// Commands are declared in manifest.json under "commands".
// Background resolves the window/tab then broadcasts to the side panel via
// chrome.runtime.sendMessage (received by the panel's onMessage listener).
chrome.commands.onCommand.addListener((command) => {
  if (command === 'open-side-panel') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const windowId = tabs[0]?.windowId;
      if (windowId !== undefined) chrome.sidePanel.open({ windowId });
    });
    return;
  }

  // These commands target the side panel UI — send as runtime broadcast.
  const panelCommands: Record<string, string> = {
    'activate-voice': 'ACTIVATE_VOICE',
    'open-qna': 'OPEN_QNA',
    'toggle-sr-mode': 'TOGGLE_SR_MODE',
  };
  const type = panelCommands[command];
  if (type) {
    // Open the panel first (in case it's closed), then send after a brief delay
    // to ensure the panel's onMessage listener is registered.
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const windowId = tabs[0]?.windowId;
      if (windowId !== undefined) {
        chrome.sidePanel.open({ windowId }).then(() => {
          setTimeout(() => {
            chrome.runtime.sendMessage({ type }).catch(() => {});
          }, 150);
        }).catch(() => {
          // Panel may already be open; send immediately
          chrome.runtime.sendMessage({ type }).catch(() => {});
        });
      }
    });
  }
});

// ── Message relay: side panel → active tab content script ────────────────────
// Forwards all messages from the side panel to the active tab's content script.
// Background itself handles keyboard commands above; everything else is relayed.
chrome.runtime.onMessage.addListener(
  (message, _sender, sendResponse) => {
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (tabId === undefined) {
        sendResponse({ success: false, message: 'No active tab found' });
        return;
      }
      chrome.tabs.sendMessage(tabId, message, sendResponse);
    });
    return true; // keep channel open for async response
  }
);
