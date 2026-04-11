// background.js — service worker
// Handles tab queries, side panel activation, and message routing between
// the Side Panel and content scripts.

import { initTabListeners } from './tabs.js';

// Open Side Panel when the extension icon is clicked
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

// Broadcast tab switches to the Side Panel so it can restore or clear state


// ── Extraction cache ──────────────────────────────────────────────────────────
// tabId → { url, pageData, timestamp }
const extractionCache = new Map();
const analyzeDebounce = new Map(); // tabId → last analyze timestamp

function isExtractableUrl(url) {
  return url &&
    !url.startsWith('chrome://') &&
    !url.startsWith('chrome-extension://') &&
    !url.startsWith('about:') &&
    !url.startsWith('edge://') &&
    !url.startsWith('file://');
}

/**
 * Unified analysis trigger.
 * Injects content script if needed, extracts with retry, broadcasts PAGE_UPDATED.
 * Replaces the old triggerExtraction so every code path is consistent.
 */



async function analyzeTab(tabId, reason) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!isExtractableUrl(tab.url)) return null;

    const cached = extractionCache.get(tabId);
    const wasAnalyzedBefore = !!(cached?.url === tab.url);

    // Tab activated with same URL → serve cache, no re-extraction needed
    if (reason === 'tab_activated' && cached?.url === tab.url) {
      chrome.runtime.sendMessage({
        type: 'PAGE_UPDATED', tabId, pageData: cached.pageData, fromCache: true, wasAnalyzedBefore : true
      }).catch(() => {});
      return cached.pageData;
    }

    // Debounce: skip if extracted same tab+url within 3 s
    if (cached?.url === tab.url && Date.now() - cached.timestamp < 3000) {
      chrome.runtime.sendMessage({
        type: 'PAGE_UPDATED', tabId, pageData: cached.pageData, fromCache: true
      }).catch(() => {});
      return cached.pageData;
    }

    // Step 1: Ensure content script is injected.
    // This handles tabs that were already loaded before the extension was installed
    // or before the service worker restarted.
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    } catch (e) { /* already injected or a restricted page — ignore */ }

    // Step 2: Wait briefly for the content script to settle
    await new Promise(r => setTimeout(r, 300));

    // Step 3: Extract page data with up to 3 retry attempts
    let pageData = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await new Promise((resolve, reject) => {
          chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_PAGE' }, resp => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(resp);
          });
        });
        if (response?.data) { pageData = response.data; break; }
      } catch (e) {
        await new Promise(r => setTimeout(r, 400));
      }
    }

    if (!pageData) {
      chrome.runtime.sendMessage({
        type: 'ANALYSIS_FAILED', tabId, reason: 'extraction_failed'
      }).catch(() => {});
      return null;
    }

    extractionCache.set(tabId, { url: tab.url, pageData, timestamp: Date.now() });
    chrome.runtime.sendMessage({
      type: 'PAGE_UPDATED', tabId, pageData, url: tab.url, reason
    }).catch(() => {});
    return pageData;
  } catch (e) { /* tab closed or inaccessible */ }
  return null;
}








chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') analyzeTab(tabId, 'page_loaded');
});

// SPA navigations (pushState / replaceState) — only re-analyse the active tab
chrome.webNavigation.onHistoryStateUpdated.addListener(({ tabId, frameId }) => {
  if (frameId !== 0) return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]?.id === tabId) analyzeTab(tabId, 'spa_navigation');
  });
});




// Tab switches — serve cache if URL unchanged, else re-extract
chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !isExtractableUrl(tab?.url)) return;
    chrome.runtime.sendMessage({ type: 'TAB_SWITCHED', tabId }).catch(() => {});
    analyzeTab(tabId, 'tab_activated');
  });
});

// Clear cache when tab is closed
chrome.tabs.onRemoved.addListener(tabId => {extractionCache.delete(tabId); analyzeDebounce.delete(tabId); });

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== 'install') return;
  // Open the side panel on the active tab so the inline setup flow runs there
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.windowId) chrome.sidePanel.open({ windowId: tab.windowId });
});


// -- Voice shortcut (Alt+Shift+Q) handler
chrome.commands.onCommand.addListener((command) => {
  if (command !== 'activate-voice') return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs[0]?.id) return;
    chrome.tabs.sendMessage(tabs[0].id, { type: 'ACTIVATE_VOICE' }).catch(() => {});
  });
});

// Relay messages from the side panel → active tab content script; handle side-panel requests
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'REQUEST_CURRENT_PAGE') {
    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      if (!tabs[0]?.id) {
        sendResponse({ ok: false, pageData: null, error: 'No active tab' });
        return;
      }
      const pageData = await analyzeTab(tabs[0].id, 'panel_opened');
      sendResponse({
        ok: !!pageData,
        pending: false,
        tabId: tabs[0].id,
        pageData: pageData ?? null,
        shouldAnnounce: true
      });
    });
    return true;
  }

  if (msg.type === 'CONTENT_MUTATED' && sender.tab) {
    chrome.runtime.sendMessage({
      type: 'PAGE_STALE', tabId: sender.tab.id, url: msg.url
    }).catch(() => {});
    return;
  }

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

  if(msg.type === 'ACTIVATE_VOICE') {
    // Relay from content to side panel
    chrome.runtime.sendMessage({type: 'ACTIVATE_VOICE'}).catch(() => {});
    return;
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
