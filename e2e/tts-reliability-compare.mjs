// Empirical comparison, live in the real extension's side panel page (same
// machine/OS/voice as the reported real-world bug): chrome.tts.speak() vs
// window.speechSynthesis, both driven with the SAME sentence-length segments
// the app actually produces (segmentText() splits on sentence boundaries),
// across many consecutive calls in a single long-lived session (not fresh
// reloads per call, to catch any degrade-over-session-length effect), and
// across several speech rates (BLV users commonly run 1.5x-2.5x).
//
// Also separately tests window.speechSynthesis with a long (>15s) unchunked
// utterance to check whether the previously-known ~15s Chromium truncation
// bug still reproduces, alongside the short chunked-length utterances this
// app actually uses.
import { chromium } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import os from 'os';

const EXTENSION_PATH = path.resolve('/Users/shanhtetsan/Desktop/screen-agent/dist');
const CALLS_PER_RATE = 15;
const RATES = [1.0, 1.5, 2.0, 2.5];

const SENTENCES = [
  'The quick brown fox jumps over the lazy dog near the river.',
  'Screen Agent reads this page aloud so you can navigate without looking.',
  'Please enter your email address and password to continue.',
  'The weather today is sunny with a light breeze from the west.',
  'Click the submit button once you have filled out the form.',
  'This section covers the history and founding of the organization.',
  'Search results are sorted by relevance and publication date.',
  'You can say stop at any time to interrupt the assistant.',
  'The next heading describes awards and recognition received over the years.',
  'Navigate to the settings screen to adjust your voice speed.',
  'This article discusses recent developments in renewable energy policy.',
  'The form has three required fields and one optional field.',
  'Scrolling down will reveal additional details about this topic.',
  'The assistant is now processing your request, please wait a moment.',
  'This page was last updated earlier this year according to the footer.',
];

function main() {
  return (async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-tts-compare-'));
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

    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/pages/sidepanel.html`);
    await page.waitForTimeout(1500); // let init settle so it isn't itself speaking

    // ── chrome.tts, many consecutive calls, several rates ──────────────────────
    const chromeTtsResults = await page.evaluate(
      async ({ rates, callsPerRate, sentences }) => {
        function speakOnce(text, rate) {
          return new Promise((resolve) => {
            const startedAt = Date.now();
            let gotEvent = false;
            let timedOut = false;
            const events = [];
            const timer = setTimeout(() => {
              timedOut = true;
              resolve({ text, rate, gotEvent, timedOut, events, elapsedMs: Date.now() - startedAt });
            }, 8000);
            chrome.tts.speak(text, {
              rate,
              enqueue: false,
              onEvent(ev) {
                gotEvent = true;
                events.push(ev.type);
                if (ev.type === 'end' || ev.type === 'error' || ev.type === 'cancelled') {
                  clearTimeout(timer);
                  resolve({ text, rate, gotEvent, timedOut, events, elapsedMs: Date.now() - startedAt });
                }
              },
            });
          });
        }

        const results = [];
        for (const rate of rates) {
          for (let i = 0; i < callsPerRate; i++) {
            const text = sentences[i % sentences.length];
            const r = await speakOnce(text, rate);
            results.push(r);
          }
        }
        chrome.tts.stop();
        return results;
      },
      { rates: RATES, callsPerRate: CALLS_PER_RATE, sentences: SENTENCES },
    );

    // ── window.speechSynthesis, same pattern ────────────────────────────────────
    const speechSynthResults = await page.evaluate(
      async ({ rates, callsPerRate, sentences }) => {
        function speakOnce(text, rate) {
          return new Promise((resolve) => {
            const startedAt = Date.now();
            let gotEvent = false;
            let timedOut = false;
            const events = [];
            const u = new SpeechSynthesisUtterance(text);
            u.rate = rate;
            const timer = setTimeout(() => {
              timedOut = true;
              resolve({ text, rate, gotEvent, timedOut, events, elapsedMs: Date.now() - startedAt });
            }, 8000);
            function done(type) {
              gotEvent = true;
              events.push(type);
              clearTimeout(timer);
              resolve({ text, rate, gotEvent, timedOut, events, elapsedMs: Date.now() - startedAt });
            }
            u.onstart = () => events.push('start');
            u.onend = () => done('end');
            u.onerror = () => done('error');
            window.speechSynthesis.speak(u);
          });
        }

        const results = [];
        for (const rate of rates) {
          for (let i = 0; i < callsPerRate; i++) {
            const text = sentences[i % sentences.length];
            const r = await speakOnce(text, rate);
            results.push(r);
          }
        }
        window.speechSynthesis.cancel();
        return results;
      },
      { rates: RATES, callsPerRate: CALLS_PER_RATE, sentences: SENTENCES },
    );

    // ── window.speechSynthesis, long unchunked text (>15s) — does the known
    //    truncation bug still reproduce? ────────────────────────────────────────
    const longText = Array(40).fill(
      'This is a long unchunked sentence used only to test whether speech synthesis stops early after about fifteen seconds of continuous speaking.',
    ).join(' ');

    const longTextResult = await page.evaluate(async (text) => {
      return new Promise((resolve) => {
        const startedAt = Date.now();
        const events = [];
        let boundaryCount = 0;
        let lastBoundaryCharIndex = -1;
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.0;
        u.onstart = () => events.push({ type: 'start', t: Date.now() - startedAt });
        u.onboundary = (ev) => {
          boundaryCount++;
          lastBoundaryCharIndex = ev.charIndex ?? -1;
        };
        u.onend = () => {
          events.push({ type: 'end', t: Date.now() - startedAt });
          resolve({ events, boundaryCount, lastBoundaryCharIndex, textLength: text.length, elapsedMs: Date.now() - startedAt });
        };
        u.onerror = (ev) => {
          events.push({ type: 'error', t: Date.now() - startedAt, error: ev.error });
          resolve({ events, boundaryCount, lastBoundaryCharIndex, textLength: text.length, elapsedMs: Date.now() - startedAt });
        };
        window.speechSynthesis.speak(u);
        // Safety cap so the script doesn't hang forever if it silently stalls.
        setTimeout(() => resolve({ events, boundaryCount, lastBoundaryCharIndex, textLength: text.length, elapsedMs: Date.now() - startedAt, forcedTimeout: true }), 45000);
      });
    }, longText);

    console.log('\n\n========== chrome.tts RESULTS ==========');
    for (const rate of RATES) {
      const subset = chromeTtsResults.filter((r) => r.rate === rate);
      const gotEvent = subset.filter((r) => r.gotEvent).length;
      const timedOut = subset.filter((r) => r.timedOut).length;
      console.log(`rate=${rate}: ${gotEvent}/${subset.length} got a terminal event, ${timedOut} timed out (8s) with no event at all`);
    }
    const chromeTotal = chromeTtsResults.length;
    const chromeGot = chromeTtsResults.filter((r) => r.gotEvent).length;
    console.log(`chrome.tts OVERALL: ${chromeGot}/${chromeTotal} (${((chromeGot / chromeTotal) * 100).toFixed(1)}%) calls received a real terminal onEvent`);

    console.log('\n========== window.speechSynthesis RESULTS (short, chunked-length text) ==========');
    for (const rate of RATES) {
      const subset = speechSynthResults.filter((r) => r.rate === rate);
      const gotEvent = subset.filter((r) => r.gotEvent).length;
      const timedOut = subset.filter((r) => r.timedOut).length;
      console.log(`rate=${rate}: ${gotEvent}/${subset.length} got a terminal event, ${timedOut} timed out (8s) with no event at all`);
    }
    const synthTotal = speechSynthResults.length;
    const synthGot = speechSynthResults.filter((r) => r.gotEvent).length;
    console.log(`window.speechSynthesis OVERALL (short text): ${synthGot}/${synthTotal} (${((synthGot / synthTotal) * 100).toFixed(1)}%) calls received a real terminal event`);

    console.log('\n========== window.speechSynthesis LONG UNCHUNKED TEXT (~15s+ known-bug check) ==========');
    console.log(JSON.stringify(longTextResult, null, 2));
    console.log(`Text length: ${longText.length} chars. If 'end'/'error' fired well before a plausible full read-through, or boundary events stop partway through the text (lastBoundaryCharIndex << textLength), that's the known truncation bug reproducing.`);

    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });

    fs.writeFileSync(
      '/private/tmp/claude-501/-Users-shanhtetsan-Desktop-screen-agent/ddf65acd-6aab-401b-9f8e-3be3a12ec39a/scratchpad/tts-compare-raw.json',
      JSON.stringify({ chromeTtsResults, speechSynthResults, longTextResult }, null, 2),
    );
  })();
}

await main();
