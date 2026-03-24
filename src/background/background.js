// background.js — service worker
// Handles tab queries, side panel activation, and message routing between
// the Side Panel and content scripts.

import { initTabListeners } from './tabs.js';

// Open Side Panel when the extension icon is clicked
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

// Broadcast tab switches to the Side Panel so it can restore or clear state
initTabListeners((tabId, wasAnalyzedBefore) => {
  // sendMessage may fail if the Side Panel is not open — silence the error
  chrome.runtime.sendMessage({ type: 'TAB_SWITCHED', tabId, wasAnalyzedBefore }, () => {
    void chrome.runtime.lastError;
  });
});

chrome.runtime.onInstalled.addListener(async (details) => {
  // Only trigger on a fresh install, not on extension updates or browser restarts
  if (details.reason !== 'install') return;

  // Guard against reinstalls where storage was not cleared
  const { onboardingComplete } = await chrome.storage.local.get('onboardingComplete');
  if (onboardingComplete) return;

  chrome.tabs.create({ url: chrome.runtime.getURL('pages/first-run.html'), active: true });
});

// Relay messages from popup → active tab content script
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'content') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]?.id) { sendResponse({ ok: false, error: 'No active tab' }); return; }
      chrome.tabs.sendMessage(tabs[0].id, msg, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse(resp);
        }
      });
    });
    return true; // async
  }

  if (msg.type === 'FETCH_PREVIEW') {
    fetchPagePreview(msg.url).then(data => sendResponse({ ok: !!data, data }));
    return true;
  }
});

async function fetchPagePreview(url) {
  return new Promise(async (resolve) => {
    let tabId = null;
    let resolved = false;

    function finish(data) {
      if (resolved) return;
      resolved = true;
      if (tabId !== null) chrome.tabs.remove(tabId).catch(() => {});
      resolve(data);
    }

    // Safety timeout — always closes tab after 15s
    const timeout = setTimeout(() => finish(null), 15000);

    try {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;

      chrome.tabs.onUpdated.addListener(function listener(id, info) {
        if (id !== tabId || info.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);

        chrome.scripting.executeScript(
          { target: { tabId }, files: ['content.js'] },
          () => {
            if (chrome.runtime.lastError) { clearTimeout(timeout); finish(null); return; }
            setTimeout(() => {
              chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_PAGE' }, (resp) => {
                clearTimeout(timeout);
                finish(chrome.runtime.lastError || !resp?.ok ? null : resp.data);
              });
            }, 500);
          }
        );
      });
    } catch (e) {
      clearTimeout(timeout);
      finish(null);
    }
  });
}
