// Background service worker — dumb relay + keyboard command dispatcher +
// universal SPA navigation detection.
//
// Rule: no agent business logic here. The service worker can sleep and wake
// between events without losing state because all state lives in the sidepanel.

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
    'open-mic': 'OPEN_MIC',
    'open-qna': 'OPEN_QNA',
    'toggle-sr-mode': 'TOGGLE_SR_MODE',
    'toggle-tts-pause': 'TOGGLE_TTS_PAUSE',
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

// ── Universal SPA navigation detection ───────────────────────────────────────
// Fires on ANY pushState/replaceState navigation on ANY site — React Router,
// Vue Router, Next.js, Angular, Brightspace d2l, etc. Two PAGE_NAVIGATED
// messages are broadcast per SPA nav:
//   • 300 ms — after a short settle for the initial DOM commit
//   • 1300 ms — after a longer settle for async web-component hydration
// Both notifications are universal; no per-site gating.
function broadcastPageNavigated(tabId: number, url: string): void {
  const msg = { type: 'PAGE_NAVIGATED', url, tabId };
  chrome.runtime.sendMessage(msg).catch(() => {});
}

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) return; // main frame only, ignore sub-frames
  const { tabId, url } = details;
  setTimeout(() => broadcastPageNavigated(tabId, url), 300);
  setTimeout(() => broadcastPageNavigated(tabId, url), 1300);
});

// Hard navigations: also notify after the page has fully loaded so the side
// panel can refresh its view when the user follows a regular link.
chrome.webNavigation.onCompleted.addListener((details) => {
  if (details.frameId !== 0) return;
  const { tabId, url } = details;
  setTimeout(() => broadcastPageNavigated(tabId, url), 300);
});

// ── Tab activation → notify side panel ───────────────────────────────────────
// When the user switches to a different tab, broadcast the new tab ID so the
// side panel can restore that tab's conversation history from session storage.
chrome.tabs.onActivated.addListener((activeInfo) => {
  chrome.runtime.sendMessage({ type: 'TAB_SWITCHED', tabId: activeInfo.tabId }).catch(() => {});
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
