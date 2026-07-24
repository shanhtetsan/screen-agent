// Investigates: does a chrome.tabs.sendMessage call that fails with the exact
// bfcache error text ("the page keeping the extension port is moved into
// back/forward cache, so the message channel is closed.") — which is NOT
// among the substrings loop.ts's isChannelClosed / useLoop.ts's
// isConnectionIssue checks recognize — leave the real app's loopStatus stuck
// at 'observing'/'thinking'/'acting' (Header shows "Working", Input shows
// "Processing…") forever, or does it still resolve to idle (just with a
// less-specific error message)?
//
// This drives the REAL built extension end-to-end through its actual UI
// (typing an utterance and pressing Send), with chrome.tabs.sendMessage
// monkey-patched (via an init script, before any app code runs) to always
// fail with the exact reported error text. Since this makes the very first
// EXTRACT_PAGE call in runLoop() fail, this reproduces the failure before the
// LLM is ever invoked — so it doesn't depend on WebLLM picking click_element,
// only on WebLLM reaching 'ready' so the busy-guard in useLoop.ts's submit()
// lets the call through.
import { chromium } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import os from 'os';

const EXTENSION_PATH = path.resolve('/Users/shanhtetsan/Desktop/screen-agent/dist');
const BFCACHE_ERROR_TEXT =
  'The page keeping the extension port is moved into back/forward cache, so the message channel is closed.';

async function main() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bfcache-repro-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
    ],
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extensionId = sw.url().split('/')[2];
  await sw.evaluate(() => new Promise((resolve) => {
    chrome.storage.local.set({ onboarding_complete: true }, () => resolve(undefined));
  }));

  // Need a real, active web-page tab for getActiveTabId()/ensureContentScript()
  // to resolve against (the side panel's own page doesn't count as the active
  // tab for the loop's purposes).
  const targetPage = await context.newPage();
  await targetPage.goto('https://example.com');
  await targetPage.waitForLoadState('domcontentloaded');

  const sidePanel = await context.newPage();

  // Monkey-patch BEFORE any app JS runs, so every chrome.tabs.sendMessage call
  // from the side panel (loop.ts's sendToContentTab) fails with exactly the
  // reported bfcache error text — deterministic, no reliance on ever winning a
  // real navigation timing race.
  await sidePanel.addInitScript((errorText) => {
    const realQuery = chrome.tabs.query;
    let callCount = 0;
    chrome.tabs.sendMessage = (_tabId, _message, _optionsOrCallback, maybeCallback) => {
      callCount++;
      console.log('[PATCH] chrome.tabs.sendMessage intercepted, call #' + callCount, JSON.stringify(_message));
      const callback = typeof _optionsOrCallback === 'function' ? _optionsOrCallback : maybeCallback;
      // Mirror real chrome.tabs.sendMessage: invoke callback asynchronously,
      // with chrome.runtime.lastError set and no response.
      setTimeout(() => {
        Object.defineProperty(chrome.runtime, 'lastError', {
          configurable: true,
          value: { message: errorText },
        });
        try {
          console.log('[PATCH] invoking callback with lastError set');
          callback?.(undefined);
        } finally {
          Object.defineProperty(chrome.runtime, 'lastError', {
            configurable: true,
            value: undefined,
          });
        }
      }, 50);
    };
    // keep tabs.query real — getActiveTabId() needs it to find the real tab
    chrome.tabs.query = realQuery;
  }, BFCACHE_ERROR_TEXT);

  const consoleLines = [];
  sidePanel.on('console', (msg) => consoleLines.push(msg.text()));

  await sidePanel.goto(`chrome-extension://${extensionId}/pages/sidepanel.html`);

  console.log('Waiting for model to become ready (placeholder text "Type a command…")...');
  await sidePanel.waitForSelector('#chat-input[placeholder="Type a command…"]', { timeout: 180000 });
  console.log('Model ready. Submitting an utterance...');

  // getActiveTabId() resolves against whichever tab Chrome considers active —
  // make sure that's the real web page, not the side panel's own tab.
  await targetPage.bringToFront();
  await sidePanel.waitForTimeout(200);

  await sidePanel.fill('#chat-input', 'click the sign in button');
  const beforeSubmit = Date.now();
  await sidePanel.press('#chat-input', 'Enter');

  // Poll the DOM for up to 20s to see how (and whether) the busy state resolves.
  let resolvedAt = null;
  let sawProcessing = false;
  for (let i = 0; i < 200; i++) {
    const placeholder = await sidePanel.getAttribute('#chat-input', 'placeholder').catch(() => null);
    if (placeholder === 'Processing…') sawProcessing = true;
    if (placeholder === 'Type a command…' && sawProcessing) {
      resolvedAt = Date.now();
      break;
    }
    await sidePanel.waitForTimeout(100);
  }

  const headerStatus = await sidePanel.locator('text=Ready').first().isVisible().catch(() => false);
  const finalPlaceholder = await sidePanel.getAttribute('#chat-input', 'placeholder').catch(() => null);

  console.log('\n========== RESULT ==========');
  console.log('Saw "Processing…" at all:', sawProcessing);
  console.log('Resolved back to idle:', resolvedAt !== null, resolvedAt ? `after ${resolvedAt - beforeSubmit}ms` : '(never, within 20s poll window)');
  console.log('Final placeholder text:', finalPlaceholder);
  console.log('Header shows "Ready" now:', headerStatus);

  console.log('\n========== ALL console lines ==========');
  for (const line of consoleLines) console.log(line);

  // Also print the last assistant chat message, if any, to see what message
  // (if any) the user would actually see.
  const lastMessage = await sidePanel.locator('[role="log"] p, .message, [data-role="assistant"]').last().textContent().catch(() => null);
  console.log('\nLast visible message text (best-effort selector):', lastMessage);

  await context.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

await main();
