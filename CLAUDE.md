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
│   └── sidepanel.html            Full side panel shell — setup flow + normal panel
│                                   (setup flow is inline; no separate first-run.html)
├── src/
│   ├── agent/
│   │   └── llm.js                WebLLM wrapper; heuristic fallback
│   ├── background/
│   │   ├── background.js         Service worker: toolbar click → open side panel,
│   │   │                           extraction cache, SPA navigation tracking,
│   │   │                           three-tier CONTENT_MUTATED handler,
│   │   │                           message relay, FETCH_PREVIEW handler,
│   │   │                           re-inject content script on extension update
│   │   └── tabs.js               Tab state CRUD helpers (getTabState / setTabState /
│   │                               clearTabState); imported but tab events are
│   │                               handled directly in background.js
│   ├── core/
│   │   ├── content.js            Injected page extractor. Full shadow DOM traversal
│   │   │                           via walkAll() + pierceShadowDOM(). Extracts
│   │   │                           headings, landmarks, links (light + shadow),
│   │   │                           interactive elements, forms, contact info,
│   │   │                           info cards, key action links, menu links.
│   │   │                           Site-profile-aware (Brightspace / GitHub /
│   │   │                           Wikipedia / e-commerce / generic).
│   │   ├── asr.js                Web Speech API wrapper (init / startListening /
│   │   │                           stopListening / isActive)
│   │   └── tts.js                Chrome TTS wrapper (speak / announce / pause /
│   │                               resume / stop / setRate / setPitch / loadPrefs /
│   │                               savePrefs / isSpeaking / isPaused)
│   ├── ui/
│   │   └── sidepanel.js          Side panel controller. Inline setup flow,
│   │                               per-tab state persistence, TAB_SWITCHED handler,
│   │                               SR mode (safeAnnounce / announceToSR),
│   │                               stale banner, link preview keyboard flow.
│   └── styles/style.css          Tailwind v4 dark theme
├── manifest.json
├── package.json                  npm scripts: build, dev, test:e2e
├── vite.config.js                Multi-entry Vite build (sidepanel + background);
│                                   copies icons + manifest to dist/
└── vite.content.config.js        Separate IIFE build for content.js
```

### What Each File Does

| File | Responsibility |
|------|----------------|
| `background.js` | Service worker. Opens side panel on toolbar click. Maintains `extractionCache` (tabId → `{url, pageData, timestamp}`) and `spaNavigating` map (tabId → timestamp). Calls `analyzeTab()` on page load, SPA nav, tab activation. On Brightspace SPA navs fires a second `analyzeTab('spa_settled')` after 2 s. Three-tier `CONTENT_MUTATED` handler (see §4). Relays `target:'content'` messages to the active tab. Handles `FETCH_PREVIEW` via a hidden tab. Re-injects `content.js` into all open tabs on extension install or update. |
| `tabs.js` | Exports `initTabListeners`, `getTabState`, `setTabState`, `clearTabState`. Per-tab state stored in `chrome.storage.session` under `tab_{tabId}`. `initTabListeners` is not called by `background.js`; per-tab session state is read and written by `sidepanel.js` directly. |
| `content.js` | Injected into every page (IIFE, guards re-injection with `window.__screenAgentInjected`). Site profile detection (`getSiteProfile`). Shadow DOM traversal via `walkAll()` (generator) and `pierceShadowDOM()` (recursive collector). Extracts full `pageData` object. MutationObserver sends `CONTENT_MUTATED` (debounced 1.5 s, min interval 5 s). Injects `#screen-agent-live` live region into page body. Handles `EXTRACT_PAGE`, `SCROLL_TO_XPATH`, `ACTIVATE_ELEMENT`, `WRITE_LIVE_REGION`, `ACTIVATE_VOICE`, `PING`. |
| `llm.js` | Wraps `@mlc-ai/web-llm`. Exports `initEngine`, `generateOutline`, `answerQuestion`, `generateLinkPreview`, `getEngineStatus`. Falls back to keyword heuristics when `engineStatus === 'unavailable'`. |
| `tts.js` | Thin wrapper over `chrome.tts`. Exports `speak`, `announce`, `stop`, `pause`, `resume`, `setRate`, `setPitch`, `setEnabled`, `isSpeaking`, `isPaused`, `loadPrefs`, `savePrefs`. |
| `asr.js` | Wrapper over `webkitSpeechRecognition`. Requests mic permission via `getUserMedia` before starting. Single-shot (`continuous: false`), English (`en-US`), interim results enabled. |
| `sidepanel.js` | Primary UI controller. Inline 5-step setup flow (welcome → mic → rate → system check → ready) that writes `setupComplete` to storage. Normal panel: Page Map tab (gist summary, outline, key actions, forms, contact, interactive elements, content links, landmarks) and Q&A tab (voice + text chat). SR mode (`_ttsEnabled` flag, `safeAnnounce`, `announceToSR`, focus management on answer bubbles). Per-tab state persisted to `chrome.storage.session`. |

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
    └─ EXTRACT_PAGE       → returns pageData
       SCROLL_TO_XPATH    → scrolls + highlights element
       ACTIVATE_ELEMENT   → navigates to or clicks element by data-screen-agent-id
       WRITE_LIVE_REGION  → updates #screen-agent-live on the page
       PING               → returns { ok: true }

content.js ──CONTENT_MUTATED──► background.js ──(tier logic)──► sidepanel.js
                                                                  PAGE_UPDATED (silent re-analyse)
                                                               or PAGE_STALE (show banner)

background.js ──PAGE_UPDATED { reason }──► sidepanel.js
background.js ──TAB_SWITCHED { tabId }──► sidepanel.js

sidepanel.js ──REQUEST_CURRENT_PAGE──► background.js ──analyzeTab──► content.js
sidepanel.js ──FETCH_PREVIEW { url }──► background.js
    (background creates hidden tab, injects content.js, returns pageData, removes tab)

Alt+Shift+Q ──ACTIVATE_VOICE──► background.js ──► sidepanel.js ──► btnVoice.click()
content.js  ──ACTIVATE_VOICE──► background.js ──► sidepanel.js
```

**Message types:**

| Message | Direction | Handler |
|---------|-----------|---------|
| `EXTRACT_PAGE` | sidepanel → background → content | Returns full `pageData` |
| `SCROLL_TO_XPATH` | sidepanel → background → content | Scrolls to and briefly highlights element |
| `ACTIVATE_ELEMENT` | sidepanel → background → content | Navigates (href) or clicks element by `data-screen-agent-id`; fallback to text match |
| `WRITE_LIVE_REGION` | sidepanel → background → content | Writes text into `#screen-agent-live` on the page |
| `PING` | sidepanel → background → content | Checks whether content script is alive |
| `ACTIVATE_VOICE` | keyboard shortcut or content → background → sidepanel | Triggers mic button click in side panel |
| `FETCH_PREVIEW` | sidepanel → background | Background opens hidden tab, extracts, returns `pageData` |
| `REQUEST_CURRENT_PAGE` | sidepanel → background | Triggers `analyzeTab('panel_opened')`, returns `pageData` |
| `CONTENT_MUTATED` | content → background | MutationObserver fired; background applies tier logic |
| `PAGE_UPDATED` | background → sidepanel | Analysis result; `reason: 'content_updated'` triggers silent replace |
| `PAGE_STALE` | background → sidepanel | Tier-3 mutation — show stale banner |
| `ANALYSIS_FAILED` | background → sidepanel | Extraction failed; show error message |
| `TAB_SWITCHED` | background → sidepanel | Carries `tabId`; sidepanel restores or clears tab state |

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

**Build outputs:**

```
dist/
├── sidepanel.js          main UI bundle (from vite.config.js entry)
├── background.js         service worker bundle
├── content.js            IIFE content script (from vite.content.config.js)
├── chunks/               shared chunk files
├── assets/               CSS bundle
├── manifest.json         (copied from root)
└── icons/                (copied from root)
```

`content.js` is built by a separate Vite config (`vite.content.config.js`,
format `'iife'`, `inlineDynamicImports: true`) so it can be injected into
arbitrary tabs via `chrome.scripting.executeScript`.

---

## 4. Important Patterns

### Message Passing

All messages from sidepanel targeting a page's content script must be routed
through `background.js`. Set `target: 'content'` on the message —
`background.js` forwards it to the active tab via `chrome.tabs.sendMessage`.

```js
// sidepanel.js
chrome.runtime.sendMessage(
  { target: 'content', type: 'EXTRACT_PAGE' },
  (response) => { /* response.data = pageData */ }
);
```

`FETCH_PREVIEW` and `REQUEST_CURRENT_PAGE` are handled directly in
`background.js`, not forwarded to the content script as-is.

### TTS: `speak` vs `announce` vs `safeAnnounce` vs `announceToSR`

| | `speak(text, opts)` | `announce(message, priority)` | `safeAnnounce(msg, priority)` | `announceToSR(text)` |
|---|---|---|---|---|
| **Defined in** | `tts.js` | `tts.js` | `sidepanel.js` | `sidepanel.js` |
| **Use for** | Page content narration, chat answers | System status alerts | Status alerts respecting SR mode | SR-mode answer/gist delivery |
| **In SR mode** | Silenced by `_ttsEnabled` check at call site | Always speaks (bypasses SR guard — used for mode-change confirmations) | Returns immediately (`_ttsEnabled === false`) | Writes to `#sa-panel-live` live region |
| **Respects pause** | Yes | No — always preempts | Delegates to `announce` | N/A (DOM write) |
| **`_answerRecentlySpoken` guard** | Not checked | Not checked | Returns immediately if guard is set | Not checked |

```js
// Page content / answer
if (_ttsEnabled) speak(answer, { interrupt: true });
else             announceToSR(answer);

// System status (suppressed in SR mode, suppressed if answer just spoken)
safeAnnounce('Page map ready.', 'assertive');

// Mode change confirmation — always heard
announce('Screen reader mode on. Screen Agent voice disabled.', 'assertive');
```

**`_answerRecentlySpoken`** is set for 8 seconds after any answer is
spoken/announced. It prevents `safeAnnounce` from overwriting the live region
with the gist while the screen reader is still reading the answer.

### Three-Tier CONTENT_MUTATED Handler (`background.js`)

When `content.js` fires `CONTENT_MUTATED` (debounced 1.5 s, min interval 5 s):

| Tier | Condition | Action |
|------|-----------|--------|
| 0 | Within 5 s of `onHistoryStateUpdated` | Suppress — SPA navigation still settling |
| 1 | Within 2 s of last analysis timestamp | Suppress — page still evaluating JS bundles / web-component constructors |
| 2 | 2–30 s after last analysis | Silent re-extract (`analyzeTab('content_updated')`) — async components finished rendering. `PAGE_UPDATED { reason: 'content_updated' }` forces a silent panel replace via `handlePageUpdated({ forceReplace: true })`. |
| 3 | > 30 s after last analysis | `PAGE_STALE` → show stale banner |

### Brightspace SPA Navigation (`background.js`)

`onHistoryStateUpdated` fires on every Brightspace pushState:
1. Sets `spaNavigating` timestamp (suppresses CONTENT_MUTATED tier 0).
2. Clears extraction cache, calls `analyzeTab('spa_navigation')` immediately.
3. If URL matches `/brightspace|\/d2l\//i`: schedules a second
   `analyzeTab('spa_settled')` at 2 s. The second pass catches async components
   (e.g. `d2l-my-courses`) that hydrate their shadow DOM after the first pass.
   The timestamp guard self-cancels the second pass if the user navigates again.

### SR Mode (`sidepanel.js`)

SR mode is a companion mode for users already running JAWS, NVDA, or VoiceOver.
It silences Screen Agent's Chrome TTS voice so the screen reader's native engine
handles all narration without double-speech.

- **Toggle**: `#btn-sr-mode` button. Persisted as `srMode: !_ttsEnabled` in
  `chrome.storage.local`.
- **When SR mode is on**:
  - `_ttsEnabled = false`
  - `#panel-content` gets `inert=""` so keyboard focus cannot land inside it
    (screen reader users navigate the panel's focusable content via their
    reading cursor, not Tab)
  - `safeAnnounce()` returns immediately
  - `speak()` is never called; `announceToSR(text)` writes to `#sa-panel-live`
    (`role="status"`, `aria-live="assertive"`, `aria-atomic="true"`)
  - `appendMsg()` moves focus to the answer bubble (`tabindex="-1"`, focus after
    100 ms) so JAWS/NVDA/VoiceOver announces it via their reading engine
- **The two mode-change confirmations** call `announce()` directly (not
  `safeAnnounce`) so the user always hears that the mode changed regardless of
  which state they're transitioning to.

### Shadow DOM Traversal (`content.js`)

Two traversal strategies are used:

**`walkAll(root)`** — generator that yields every element in light DOM and
recursively into every open `shadowRoot`. Used by `extractInteractiveElements`,
the direct menu scan, `extractMainContentLinks` (shadow pierce pass),
`extractBrightspaceCourseName`, `extractContactInfo`, and `extractInfoCards`.

```js
function* walkAll(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node;
  while ((node = walker.nextNode())) {
    yield node;
    if (node.shadowRoot) yield* walkAll(node.shadowRoot);
  }
}
```

**`pierceShadowDOM(root, collected, depth)`** — recursive collector that
builds `{ links, text, buttons }` by walking `childNodes`. Used by
`extractShadowContent()` which provides shadow contact text to `extractContactInfo`.

**`extractMainContentLinks` shadow pierce pass** — after the initial light DOM
`querySelectorAll('a[href]')`, a second pass with `walkAll` collects anchors and
custom elements (`tag.includes('-')`) that are inside shadow roots on Brightspace
pages (profile `=== 'brightspace'`). Text resolution falls back to the shadow
host element's `aria-label` / `innerText` when a shadow `<a>`'s own `innerText`
is empty (course title lives in slotted content).

### `getPageSignature` (`sidepanel.js`)

Used to deduplicate `PAGE_UPDATED` messages and avoid re-rendering identical
state:

```js
`${data.url}::${top3HeadingTexts}::${top3ActionLinkTexts}::${linkCount}`
```

`linkCount` is included so the signature changes when Tier-2 silent re-analysis
adds course card links that weren't present in the first extraction pass.

### Storage

| Store | Key | Type | Description |
|-------|-----|------|-------------|
| `chrome.storage.local` | `setupComplete` | `boolean` | Whether the inline setup flow finished |
| `chrome.storage.local` | `modelId` | `string \| null \| undefined` | See modelId semantics below |
| `chrome.storage.local` | `modelDownloaded` | `boolean` | Whether model weights are cached |
| `chrome.storage.local` | `micGranted` | `boolean` | Microphone permission granted during setup |
| `chrome.storage.local` | `speechRate` | `number` | Speech rate chosen during setup |
| `chrome.storage.local` | `tts_rate` | `number` | Active TTS rate (read by `tts.js`) |
| `chrome.storage.local` | `tts_pitch` | `number` | Active TTS pitch |
| `chrome.storage.local` | `tts_enabled` | `boolean` | TTS globally enabled/disabled |
| `chrome.storage.local` | `srMode` | `boolean` | `true` = SR mode on (stored as `!_ttsEnabled`) |
| `chrome.storage.session` | `tab_{tabId}` | `object` | Per-tab: `{ url, pageData, chatHistory, outlineLines, gistLine, analyzedAt }` |

**`modelId` semantics** (`src/agent/llm.js`):

```
modelId === undefined  →  key absent — setup not yet run
                          → use FALLBACK_MODEL_ID ('Llama-3.2-1B-Instruct-q4f32_1-MLC')

modelId === null       →  setup ran; device has no capable WebGPU hardware
                          → engineStatus = 'unavailable', heuristic-only mode

modelId === '<string>' →  setup ran, WebGPU available
                          → 3B model if adapter.limits.maxBufferSize >= 3 GB
                          → 1B model otherwise
```

`chrome.storage.local.get` returns `{}` for absent keys, so a missing `modelId`
produces `undefined` — not `null`. The `=== null` and `=== undefined` checks in
`initEngine` must not be swapped.

---

## 5. Known Constraints

**Mic permission cannot be requested from a Chrome popup window.**
Microphone permission must be requested from a tab context — the side panel
qualifies. The inline setup flow in `sidepanel.js` handles the initial grant via
`navigator.mediaDevices.getUserMedia`. Subsequent voice input is gated on the
saved `micGranted` flag.

**`SCROLL_TO_XPATH` cannot reach shadow DOM elements.**
`document.evaluate(xpath, document, …)` cannot pierce shadow roots. XPaths
generated for elements inside shadow roots are positional paths anchored within
the shadow tree; they resolve to `null` in the document context.
`scrollToXPath()` logs a console warning and returns `false` silently.
Activation (click/navigate) still works via `ACTIVATE_ELEMENT` using
`data-screen-agent-id` tags, which `findInShadowDOM()` resolves with `walkAll`.

**`extractKeyActionLinks` is light DOM only.**
`extractKeyActionLinks()` uses `document.querySelectorAll` and does not call
`walkAll`. Action buttons inside custom elements (e.g. Brightspace course cards)
will not appear in the Key Actions section of the Page Map.

**TTS `enqueue` must always be `false`.**
Never pass `enqueue: true` to `chrome.tts.speak`. Queued utterances bypass the
pause/resume state machine and cannot be stopped cleanly. Every `chrome.tts.speak`
call in `tts.js` sets `enqueue: false` and is preceded by `chrome.tts.stop()`.
Maintain this invariant at all new TTS call sites.

**`modelId` null vs undefined distinction.**
`null` means setup ran and the device has no capable WebGPU. `undefined` means
setup has not run. In `initEngine`, the `=== null` branch sets
`engineStatus = 'unavailable'` and returns early; the `=== undefined` branch
falls through to the 1B fallback. These two states must not be conflated.

**`inert` on `#panel-content` in SR mode.**
When SR mode is active, `#panel-content` carries `inert=""`. Tab navigation
cannot enter the panel body — screen reader users navigate via their reading
cursor instead. The `#btn-sr-mode` button is outside `#panel-content` and
remains reachable. Ensure any future controls that must be Tab-reachable in SR
mode are also placed outside `#panel-content`.

---

## 6. Current Development Focus

### Brightspace Extraction (complete)

Full shadow DOM traversal is implemented. Course links on the home page
(`d2l-my-courses`) are extracted via the `extractMainContentLinks` shadow pierce
pass. The Brightspace 2 s delayed re-analysis (`spa_settled`) ensures async-
rendered course cards are captured after the SPA navigation settles. Course name
is resolved from `document.title` or `d2l-breadcrumb-item` shadow DOM elements.

### SR Mode (complete)

SR mode silences Screen Agent's Chrome TTS and delivers all answers via the
`#sa-panel-live` live region inside the side panel DOM. JAWS, NVDA, and
VoiceOver pick up these announcements natively. Focus is moved to assistant
answer bubbles (`tabindex="-1"`) so screen readers read them immediately via
their virtual cursor.

### Link Preview (complete)

When a user activates an external link in the Page Map the extension offers a
two-option keyboard flow in the Q&A panel:
- `1` — Quick Summary: fetches the linked page via `FETCH_PREVIEW`, runs
  `generateLinkPreview` in `llm.js`, speaks (or announces to SR region) the result
- `2` — Go There: navigates the active tab to the URL
- `Escape` — dismiss

### Next: Formal User Study

Weekly testing sessions with 6 BLV participants at BMCC. The current extraction
pipeline and SR mode are stable enough for study use. Regressions in TTS
narration, keyboard navigation, or interaction latency will surface immediately
in participant sessions. Changes to narration wording, response phrasing, or key
bindings must be verified against the BLV interaction model before merging.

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
