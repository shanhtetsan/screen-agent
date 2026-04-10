# Screen Agent — Developer Reference

Screen Agent is a Chrome extension (Manifest V3) providing local, voice-first
conversational web navigation for blind and low-vision (BLV) users. The LLM
(Llama-3.2) runs entirely in-browser via WebGPU using `@mlc-ai/web-llm`. No
data leaves the device.

---

## 1. Project Overview

| Property        | Value                                            |
|-----------------|--------------------------------------------------|
| Extension type  | Chrome MV3                                       |
| Primary UI      | Side panel (opens on toolbar click)              |
| LLM runtime     | `@mlc-ai/web-llm` (WebGPU, in-browser)           |
| TTS             | Chrome TTS API (`chrome.tts`)                    |
| ASR             | Web Speech API (`webkitSpeechRecognition`)        |
| Build tool      | Vite 5 + Tailwind v4                             |
| Minification    | Disabled (`minify: false` in `vite.config.js`)   |

---

## 2. Architecture

### Folder Structure

```
screen-agent/
├── icons/                        16 / 32 / 48 / 128 px toolbar icons
├── pages/
│   ├── popup.html                420×520–600 px popup shell
│   ├── sidepanel.html            100 vh side panel shell (primary UI)
│   └── first-run.html            5-step onboarding wizard
├── src/
│   ├── agent/
│   │   └── llm.js                WebLLM wrapper; heuristic fallback
│   ├── background/
│   │   ├── background.js         Service worker: toolbar click → open side panel,
│   │   │                           message relay, FETCH_PREVIEW handler,
│   │   │                           first-install onboarding trigger
│   │   └── tabs.js               Tab state tracker; chrome.storage.session CRUD
│   ├── core/
│   │   ├── content.js            Injected page extractor (headings / landmarks /
│   │   │                           links / forms / contact info / segments)
│   │   ├── asr.js                Web Speech API wrapper (start / stop / result cb)
│   │   └── tts.js                Chrome TTS wrapper (speak / announce / pause /
│   │                               resume / stop / rate / pitch)
│   ├── ui/
│   │   ├── popup.js              Popup controller (legacy / small-screen)
│   │   ├── sidepanel.js          Side panel controller; mirrors popup.js +
│   │   │                           per-tab state persistence + TAB_SWITCHED handler
│   │   └── first-run.js          Onboarding flow controller (5 steps)
│   └── styles/style.css          Tailwind v4 dark theme
├── manifest.json
├── package.json                  npm scripts: build, dev
└── vite.config.js                Multi-entry Vite build; copies icons + manifest
```

### What Each File Does

| File | Responsibility |
|------|----------------|
| `background.js` | Service worker. Opens side panel on toolbar click via `chrome.sidePanel.open`. Relays `target: 'content'` messages to the active tab's content script. Handles `FETCH_PREVIEW` by creating a hidden tab, injecting `content.js`, waiting for load, and returning `pageData`. Triggers first-run page on fresh install. |
| `tabs.js` | Exports `initTabListeners`, `getTabState`, `setTabState`, `clearTabState`. Listens to `chrome.tabs.onActivated`, `onUpdated`, `onRemoved`. Stores per-tab state in `chrome.storage.session` under key `tab_{tabId}`. Broadcasts `TAB_SWITCHED` to the side panel on every tab change. |
| `content.js` | Injected into every page. Guards double-injection with `window.__screenAgentInjected`. Extracts `{ title, url, gistText, headings, landmarks, links, forms, contactInfo, keyActionLinks, segments }` from light DOM only. Responds to `EXTRACT_PAGE`, `SCROLL_TO_XPATH`, and `PING` messages. |
| `llm.js` | Wraps `@mlc-ai/web-llm`. Exports `initEngine`, `generateOutline`, `answerQuestion`, `generateLinkPreview`, `getEngineStatus`. Falls back to keyword heuristics when engine status is `'unavailable'`. |
| `tts.js` | Thin wrapper over `chrome.tts`. Exports `speak`, `announce`, `stop`, `pause`, `resume`, `setRate`, `setPitch`, `setEnabled`, `loadPrefs`, `savePrefs`. |
| `asr.js` | Wrapper over `webkitSpeechRecognition`. Requests mic permission via `getUserMedia` before starting. Single-shot (`continuous: false`), English (`en-US`), interim results enabled. |
| `popup.js` | Popup controller. Manages outline / chat / nav tabs, TTS controls, voice input, and link preview keyboard flow. Imports from `llm.js`, `tts.js`, `asr.js`. |
| `sidepanel.js` | Mirrors `popup.js`. Additionally listens for `TAB_SWITCHED` messages from `background.js` and restores or clears per-tab state from `chrome.storage.session`. |
| `first-run.js` | 5-step onboarding: welcome → mic permission → speech rate → WebGPU check / model select → ready. Writes `onboardingComplete`, `modelId`, `micGranted`, `speechRate` to `chrome.storage.local`. Self-contained; no imports from other `src/` files. |

### Component Communication

```
Toolbar click
    │
    ▼
background.js ──chrome.sidePanel.open()──► sidepanel.html / sidepanel.js
    │
    │  Relay: msg.target === 'content'
    │  chrome.tabs.sendMessage(activeTab, msg)
    ▼
content.js  (injected in active tab)
    └─ EXTRACT_PAGE    → returns pageData
       SCROLL_TO_XPATH → scrolls + highlights element
       PING            → returns { ok: true }

sidepanel.js / popup.js ──runtime.sendMessage({ target:'content', type:'EXTRACT_PAGE' })──► background.js
                                                                                                │
                                                                         chrome.tabs.sendMessage ◄──┘
                                                                                  │
                                                                             content.js

background.js ──runtime.sendMessage({ type:'TAB_SWITCHED', tabId, wasAnalyzedBefore })──► sidepanel.js

sidepanel.js / popup.js ──runtime.sendMessage({ type:'FETCH_PREVIEW', url })──► background.js
    (background creates hidden tab, injects content.js, returns pageData, removes tab)
```

**Message types:**

| Message | Direction | Handler |
|---------|-----------|---------|
| `EXTRACT_PAGE` | popup/sidepanel → background → content | Returns full `pageData` |
| `SCROLL_TO_XPATH` | popup/sidepanel → background → content | Scrolls to and briefly highlights element |
| `PING` | popup/sidepanel → background → content | Checks whether content script is alive |
| `FETCH_PREVIEW` | popup/sidepanel → background | Background opens hidden tab, injects `content.js`, returns `pageData` for linked page |
| `TAB_SWITCHED` | background → sidepanel | Carries `tabId` + `wasAnalyzedBefore`; sidepanel restores or clears state |

**Content script injection flow** (popup/sidepanel, used before `EXTRACT_PAGE`):
1. Send `PING` via background relay.
2. If no response (script not yet running), call `chrome.scripting.executeScript` to inject `content.js`.
3. Wait 200 ms, then send the intended message.

---

## 3. Key Commands

```bash
# Install dependencies
npm install

# Production build → dist/
npm run build

# Watch mode (rebuild on save)
npm run dev
```

**Loading in Chrome:**
1. Go to `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select the `dist/` folder

**Build outputs** (`entryFileNames: '[name].js'` in `vite.config.js`):

```
dist/
├── popup.js          sidepanel.js          first-run.js
├── background.js     content.js
├── chunks/           shared chunk files
├── assets/           CSS bundle
├── manifest.json     (copied from root)
└── icons/            (copied from root)
```

---

## 4. Important Patterns

### Message Passing

All messages from popup/sidepanel targeting a page's content script must be
routed through `background.js`. Set `target: 'content'` on the message —
`background.js` forwards it to the active tab via `chrome.tabs.sendMessage`.

```js
// popup.js / sidepanel.js
chrome.runtime.sendMessage(
  { target: 'content', type: 'EXTRACT_PAGE' },
  (response) => { /* response.data = pageData */ }
);
```

`FETCH_PREVIEW` is handled directly in `background.js`, not forwarded:

```js
chrome.runtime.sendMessage({ type: 'FETCH_PREVIEW', url }, (resp) => {
  if (resp.ok) { /* resp.data = pageData of the linked page */ }
});
```

### TTS: `speak` vs `announce`

| | `speak(text, opts)` | `announce(message, priority)` |
|---|---|---|
| **Use for** | Page content narration, chat answers | System status alerts |
| **Respects pause state** | Yes — if `_paused`, saves to `_pendingText` and returns silently | No — always interrupts, clears pause state |
| **Stops current speech** | Always calls `chrome.tts.stop()` first | Always calls `chrome.tts.stop()` first |
| **`interrupt` option** | Honoured (`interrupt: true` for explicit preemption) | Ignored — always preempts |
| **`enqueue`** | Always `false` | Always `false` |

```js
// Content narration
speak(outlineText);                      // replace current utterance
speak(answer, { interrupt: true });      // explicitly stop and speak immediately

// System alert
announce('Model ready.', 'assertive');   // always interrupts regardless of state
```

**Pause / resume** is simulated. Chrome TTS has no native pause. `pause()` calls
`chrome.tts.stop()` and saves `_currentText` to `_pendingText`. `resume()`
re-speaks `_pendingText` from the beginning. If paused mid-sentence, playback
restarts from the beginning of that sentence.

**Rate changes mid-utterance** require stop + re-speak. `setRate()` handles
this automatically when `_speaking` is true.

### Storage

| Store | Key | Type | Description |
|-------|-----|------|-------------|
| `chrome.storage.local` | `onboardingComplete` | `boolean` | Whether first-run finished |
| `chrome.storage.local` | `modelId` | `string \| null \| undefined` | See modelId semantics below |
| `chrome.storage.local` | `modelDownloaded` | `boolean` | Whether model weights are cached |
| `chrome.storage.local` | `micGranted` | `boolean` | Microphone permission granted |
| `chrome.storage.local` | `speechRate` | `number` | User's chosen TTS speed |
| `chrome.storage.local` | `tts_rate` | `number` | Active TTS rate (used by `tts.js`) |
| `chrome.storage.local` | `tts_pitch` | `number` | Active TTS pitch |
| `chrome.storage.local` | `tts_enabled` | `boolean` | TTS globally enabled/disabled |
| `chrome.storage.session` | `tab_{tabId}` | `object` | Per-tab: `{ url, pageData, chatHistory, outline, analyzedAt }` |

**`modelId` semantics** (`src/agent/llm.js`):

```
modelId === undefined  →  key absent from storage → onboarding not yet run
                          → use FALLBACK_MODEL_ID ('Llama-3.2-1B-Instruct-q4f32_1-MLC')

modelId === null       →  onboarding ran; device has no capable WebGPU hardware
                          → engineStatus = 'unavailable', heuristic-only mode

modelId === '<string>' →  onboarding ran, WebGPU available
                          → 3B model if adapter.limits.maxBufferSize >= 3 GB
                          → 1B model otherwise
```

`chrome.storage.local.get` returns `{}` for absent keys, so a missing `modelId`
produces `undefined` — not `null`. The `=== null` and `=== undefined` checks in
`initEngine` must not be swapped.

---

## 5. Known Constraints

**Mic permission cannot be requested from the popup window.**
Chrome popup windows are not tab contexts. Calling
`navigator.mediaDevices.getUserMedia({ audio: true })` from the popup will
silently fail or return a `NotAllowedError`. Microphone permission must be
requested from a content script or the side panel. The ASR onboarding step in
`first-run.js` handles the initial grant; subsequent use is gated on the saved
`micGranted` flag.

**Shadow DOM is not traversed.**
`content.js` uses only `document.querySelectorAll` and a standard `TreeWalker`
on `document.body` (light DOM). No `shadowRoot` traversal is implemented.
Elements inside shadow roots — links, form fields, ARIA landmarks — are
invisible to the extractor. Pages that rely heavily on custom elements with
shadow DOM will return incomplete `pageData`.

**TTS `enqueue` must always be `false`.**
Never pass `enqueue: true` to `chrome.tts.speak`. Queued utterances bypass the
pause/resume state machine and cannot be stopped cleanly. Every call to
`chrome.tts.speak` in `tts.js` sets `enqueue: false` and is preceded by
`chrome.tts.stop()`. Maintain this invariant when adding new TTS call sites.

**`modelId` null vs undefined distinction.**
`null` means onboarding ran and the device has no capable WebGPU. `undefined`
means onboarding has not run. In `initEngine`, the `=== null` branch sets
`engineStatus = 'unavailable'` and returns early; the `=== undefined` branch
falls through to the 1B fallback. These two states must not be conflated. When
writing `modelId` from `first-run.js`, the value written is explicitly `null`
(no WebGPU) or the model ID string (WebGPU available) — never `undefined`.

---

## 6. Current Development Focus

### Side Panel Migration

`sidepanel.js` is the primary interface going forward. It mirrors `popup.js`
and adds:
- Per-tab state persistence via `chrome.storage.session` keyed by `tab_{tabId}`
- `TAB_SWITCHED` message listener to restore or clear tab state on navigation
- `currentTabId` tracking updated on boot and on every tab switch

`popup.js` remains for legacy / smaller-screen contexts but is no longer the
primary surface. The toolbar click action in `background.js` now opens the side
panel (`chrome.sidePanel.open`), not the popup.

### ARIA Extraction (`content.js`)

Active work on improving semantic extraction from page structure:
- Landmark labels resolved via `aria-label` then `aria-labelledby`
- Form field labels resolved in priority order: `<label for="">`, `aria-label`,
  `aria-labelledby`, `placeholder`, input `name`
- Link text prefers `aria-label` over visual `innerText`
- Form purpose resolved via `aria-label`, `aria-labelledby`, nearest preceding
  heading within 200 px, form `id`, or fallback `"Form"`

### Link Preview

When a user activates an external link the extension offers a two-option
keyboard flow:
- `1` — Quick Summary: fetches the linked page via `FETCH_PREVIEW`, runs
  `generateLinkPreview` in `llm.js`, speaks the result
- `2` — Go There: navigates the active tab to the URL
- `Escape` — dismiss

`background.js` handles `FETCH_PREVIEW` by creating a hidden (inactive) tab,
waiting for `status: 'complete'`, injecting `content.js`, calling
`EXTRACT_PAGE`, then removing the tab. A 15-second safety timeout closes the
tab if anything stalls. The keyboard listener is attached per link interaction
and removed on resolution.

---

## 7. Research Context

| Item | Detail |
|------|--------|
| Institution | BMCC (Borough of Manhattan Community College) |
| Project type | Faculty-directed research |
| Target venues | CHI and ASSETS conferences |
| Participants | 6 BLV (blind and low-vision) users, weekly testing sessions |
| Privacy principle | Fully local LLM — no user data leaves the device |
| Models | Llama-3.2-3B (`q4f32_1-MLC`) or Llama-3.2-1B (`q4f32_1-MLC`) via `@mlc-ai/web-llm`, running on WebGPU in-browser |

Weekly participant testing sessions mean that regressions in TTS narration,
keyboard navigation, or interaction latency will surface quickly. Changes
affecting user-facing behaviour — narration wording, response phrasing, key
bindings — should be verified against the BLV interaction model before merging.
