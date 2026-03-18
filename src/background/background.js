// background.js — service worker
// Handles tab queries and message routing between popup and content scripts

chrome.runtime.onInstalled.addListener(() => {
  console.log('[ScreenAgent] Extension installed.');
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
