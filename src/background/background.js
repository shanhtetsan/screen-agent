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

// Tier-2 CONTENT_MUTATED can fire every ~5 s on noisy SPA/docs; cap silent re-analysis.
const TIER2_REANALYZE_MIN_MS = 20000;
const lastTier2ContentAnalyzeOkAt = new Map(); // tabId → ts after successful extract
const tier2AnalyzeInFlight = new Set(); // tabId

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

async function analyzeTab(tabId, reason, { forceFresh = false } = {}) {
  try {
    const tab = await chrome.tabs.get(tabId);

    if (!isExtractableUrl(tab.url)) {
      return { pageData: null, fromCache: false, wasAnalyzedBefore: false };
    }

    const cached = extractionCache.get(tabId);
    const wasAnalyzedBefore = !!(cached?.url === tab.url);

    // Tab activated with same URL → serve cache, no re-extraction needed
    if (reason === 'tab_activated' && cached?.url === tab.url) {
      chrome.runtime.sendMessage({
        type: 'PAGE_UPDATED',
        tabId,
        pageData: cached.pageData,
        fromCache: true,
        wasAnalyzedBefore: true,
      }).catch(() => {});
      return { pageData: cached.pageData, fromCache: true, wasAnalyzedBefore: true };
    }

    // Debounce: skip if extracted same tab+url within 3 s
    if (!forceFresh && cached?.url === tab.url && Date.now() - cached.timestamp < 3000) {
      chrome.runtime.sendMessage({
        type: 'PAGE_UPDATED',
        tabId,
        pageData: cached.pageData,
        fromCache: true,
      }).catch(() => {});
      // Tier 2 invoked us but extraction is pointless — still advances throttle so
      // MutationObserver pings do not hammer this branch every ~5 s.
      if (reason === 'content_updated') {
        lastTier2ContentAnalyzeOkAt.set(tabId, Date.now());
      }
      return { pageData: cached.pageData, fromCache: true, wasAnalyzedBefore };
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
        type: 'ANALYSIS_FAILED',
        tabId,
        reason: 'extraction_failed',
      }).catch(() => {});
      console.warn('[ScreenAgent] extraction failed after 3 attempts', { tabId, reason });
      return { pageData: null, fromCache: false, wasAnalyzedBefore };
    }

    const analyzedAt = Date.now();
    extractionCache.set(tabId, { url: tab.url, pageData, timestamp: analyzedAt });

    if (reason === 'content_updated') {
      lastTier2ContentAnalyzeOkAt.set(tabId, analyzedAt);
    } else {
      lastTier2ContentAnalyzeOkAt.delete(tabId);
    }

    chrome.runtime.sendMessage({
      type: 'PAGE_UPDATED',
      tabId,
      pageData,
      url: tab.url,
      reason,
    }).catch(() => {});
    return { pageData, fromCache: false, wasAnalyzedBefore };
  } catch (e) {
    /* tab closed or inaccessible */
  }
  return { pageData: null, fromCache: false, wasAnalyzedBefore: false };
}


// Brightspace home widgets (d2l-my-courses) hydrate after the first page_loaded pass.
const pageLoadSettle = new Map(); // tabId → token

function scheduleBrightspaceSettlePasses(tabId, url) {
  if (!/brightspace|\/d2l\//i.test(url || '')) return;
  const token = Date.now();
  pageLoadSettle.set(tabId, token);
  for (const delayMs of [2000, 5000]) {
    setTimeout(() => {
      if (pageLoadSettle.get(tabId) !== token) return;
      extractionCache.delete(tabId);
      analyzeTab(tabId, 'page_settled');
    }, delayMs);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  analyzeTab(tabId, 'page_loaded');
  scheduleBrightspaceSettlePasses(tabId, tab?.url);
});

// SPA navigations (pushState / replaceState) — only re-analyse the active tab
const spaNavigating = new Map(); // tabId → timestamp

chrome.webNavigation.onHistoryStateUpdated.addListener(({ tabId, frameId, url }) => {
  if (frameId !== 0) return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]?.id !== tabId) return;

    const navTimestamp = Date.now();
    spaNavigating.set(tabId, navTimestamp); // mark as navigating
    extractionCache.delete(tabId);
    analyzeTab(tabId, 'spa_navigation');

    // Brightspace custom elements (e.g. d2l-my-courses on the home page)
    // hydrate their shadow DOM asynchronously after pushState fires.
    // The first analyzeTab pass above runs at ~300 ms and misses course cards
    // that aren't in the shadow DOM yet.  A second pass at 2 s catches them.
    // The timestamp guard self-cancels this if the user navigates again first.
    if (/brightspace|\/d2l\//i.test(url || '')) {
      setTimeout(() => {
        if (spaNavigating.get(tabId) !== navTimestamp) return; // navigated again — abort
        extractionCache.delete(tabId);
        analyzeTab(tabId, 'spa_settled');
      }, 2000);
    }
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
chrome.tabs.onRemoved.addListener((tabId) => {
  extractionCache.delete(tabId);
  analyzeDebounce.delete(tabId);
  spaNavigating.delete(tabId);
  pageLoadSettle.delete(tabId);
  lastTier2ContentAnalyzeOkAt.delete(tabId);
  tier2AnalyzeInFlight.delete(tabId);
});

chrome.runtime.onInstalled.addListener(async (details) => {
  // Re-inject content script into already-open tabs so the new build takes
  // effect immediately without requiring manual tab refreshes.
  if (details.reason === 'install' || details.reason === 'update') {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!isExtractableUrl(tab.url)) continue;
      // Clear the IIFE guard first so the fresh content script actually runs
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => { window.__screenAgentInjected = false; }
      }).then(() =>
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        })
      ).catch(() => {});
    }
  }

  // Open the side panel on the active tab so the inline setup flow runs there
  if (details.reason !== 'install') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.windowId) chrome.sidePanel.open({ windowId: tab.windowId });
});


// -- Keyboard shortcut handler
chrome.commands.onCommand.addListener((command) => {
  if (command === 'open-side-panel') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.windowId) chrome.sidePanel.open({ windowId: tabs[0].windowId });
    });
  }
  if (command === 'open-qna') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]?.windowId) return;
      chrome.sidePanel.open({ windowId: tabs[0].windowId });
      setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'open-qna' }).catch(() => {});
      }, 300);
    });
  }
 
  if (command === 'activate-voice') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]?.id) return;
      chrome.tabs.sendMessage(tabs[0].id, { type: 'ACTIVATE_VOICE' }).catch(() => {});
    });
  }
  if (command === 'toggle-sr-mode') {
  chrome.runtime.sendMessage({ type: 'toggle-sr-mode' }).catch(() => {});
}
});

// Relay messages from the side panel → active tab content script; handle side-panel requests
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'REQUEST_CURRENT_PAGE') {
    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      if (!tabs[0]?.id) {
        sendResponse({ ok: false, pageData: null, error: 'No active tab' });
        return;
      }
      // Do not forceFresh: tab_activated + panel open in quick succession should
      // hit the 3 s same-URL debounce and avoid a redundant EXTRACT_PAGE pass.
      const analysis = await analyzeTab(tabs[0].id, 'panel_opened');
      sendResponse({
        ok: !!analysis.pageData,
        pending: false,
        tabId: tabs[0].id,
        pageData: analysis.pageData ?? null,
        fromCache: !!analysis.fromCache,
        wasAnalyzedBefore: !!analysis.wasAnalyzedBefore,
        shouldAnnounce: true
      });
    });
    return true;
  }

  if (msg.type === 'CONTENT_MUTATED' && sender.tab) {
    const tabId = sender.tab.id;

    // Tier 0: suppress while an SPA navigation is still in progress
    const lastSpa = spaNavigating.get(tabId);
    if (lastSpa && Date.now() - lastSpa < 5000) {
      console.log('[Background-Debug] Content change received', {
        tabId,
        sinceLastExtract: (c => (c ? Date.now() - c.timestamp : null))(extractionCache.get(tabId)),
        willTriggerStale: false,
        willTriggerSilentReextract: false,
        tierChosen: 'tier0-spa-suppressed',
      });
      return;
    }

    const cached = extractionCache.get(tabId);
    const age = cached ? Date.now() - cached.timestamp : Infinity;

    if (age < 2000) {
      // Tier 1: within 2 s of a fresh analysis — page still settling
      // (JS bundles evaluating, web-component constructors running). Suppress.
      console.log('[Background-Debug] Content change received', { tabId, sinceLastExtract: age, willTriggerStale: false, willTriggerSilentReextract: false, tierChosen: 'tier1-settling-suppressed' });
      return;
    }

    if (age < 30000) {
      // Tier 2: 2–30 s after analysis — async components (e.g. d2l-my-courses)
      // may still be rendering; doc sites often stream DOM forever. Rate-limit so
      // we do not burn EXTRACT_PAGE on every MutationObserver ping (~5 s).
      const nowMs = Date.now();
      const lastOk = lastTier2ContentAnalyzeOkAt.get(tabId);
      if (
        tier2AnalyzeInFlight.has(tabId) ||
        (lastOk !== undefined && nowMs - lastOk < TIER2_REANALYZE_MIN_MS)
      ) {
        console.log('[Background-Debug] Content change received', { tabId, sinceLastExtract: age, willTriggerStale: false, willTriggerSilentReextract: false, tierChosen: 'tier2-rate-limited-suppressed' });
        return;
      }
      console.log('[Background-Debug] Content change received', { tabId, sinceLastExtract: age, willTriggerStale: false, willTriggerSilentReextract: true, tierChosen: 'tier2-silent-reextract' });
      tier2AnalyzeInFlight.add(tabId);
      analyzeTab(tabId, 'content_updated').finally(() => {
        tier2AnalyzeInFlight.delete(tabId);
      });
      return;
    }

    // Tier 3: > 30 s — genuine content change well after the last analysis.
    // Show the stale banner so the user can decide whether to refresh.
    console.log('[Background-Debug] Content change received', { tabId, sinceLastExtract: age, willTriggerStale: true, willTriggerSilentReextract: false, tierChosen: 'tier3-stale-banner' });
    chrome.runtime.sendMessage({
      type: 'PAGE_STALE', tabId, url: msg.url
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

  if (msg.type === 'OPEN_MIC_PERMISSION') {
    chrome.tabs.create({ url: chrome.runtime.getURL('mic-permission.html') });
    return;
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