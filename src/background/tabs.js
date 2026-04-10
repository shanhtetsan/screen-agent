// tabs.js — tab awareness module for the Side Panel
// Tracks which tabs have been analyzed and notifies listeners on tab switches.
// State is stored in chrome.storage.session (cleared when browser closes).

const KEY = (tabId) => `tab_${tabId}`;

/**
 * Initialize tab event listeners.
 * @param {(tabId: number, wasAnalyzedBefore: boolean) => void} onTabSwitch
 *   Called whenever the active tab changes or a tab finishes loading.
 */
export function initTabListeners(onTabSwitch) {
  // User switches to a different tab
  chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const wasAnalyzedBefore = await wasAnalyzedForUrl(tabId, tab?.url);
    onTabSwitch(tabId, wasAnalyzedBefore);
  });

  // URL changes / page navigates in the current tab
  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete') return;
    // Only fire for the currently active tab
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id !== tabId) return;
    const wasAnalyzedBefore = await wasAnalyzedForUrl(tabId, tab?.url);
    onTabSwitch(tabId, wasAnalyzedBefore);
  });

  // Tab closed — free its session storage
  chrome.tabs.onRemoved.addListener((tabId) => {
    clearTabState(tabId);
  });
}

/**
 * Retrieve stored page data for a tab.
 * @param {number} tabId
 * @returns {Promise<object|null>}
 */
export async function getTabState(tabId) {
  return new Promise((resolve) => {
    chrome.storage.session.get(KEY(tabId), (result) => {
      resolve(result[KEY(tabId)] ?? null);
    });
  });
}

async function wasAnalyzedForUrl(tabId, url) {
  if (!url) return false;
  const saved = await getTabState(tabId);
  const savedUrl = saved?.url || saved?.pageData?.url || null;
  return !!savedUrl && savedUrl === url;
}

/**
 * Persist page data for a tab.
 * @param {number} tabId
 * @param {object} data  — { url, pageData, chatHistory, outline, analyzedAt }
 */
export async function setTabState(tabId, data) {
  return new Promise((resolve) => {
    chrome.storage.session.set({ [KEY(tabId)]: data }, resolve);
  });
}

/**
 * Remove stored state for a tab (e.g. when tab is closed).
 * @param {number} tabId
 */
export async function clearTabState(tabId) {
  return new Promise((resolve) => {
    chrome.storage.session.remove(KEY(tabId), resolve);
  });
}
