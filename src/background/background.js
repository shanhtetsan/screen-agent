// background.js — service worker
// Handles tab queries and message routing between popup and content scripts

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
});
