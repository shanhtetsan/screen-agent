# Screen Agent — Developer Log

---

## 2026-05-31

### Full Codebase Read-Through

Completed a structured read of every source file. Notes below.

---

### File Map (plain English)

| File | Role |
|------|------|
| `manifest.json` | MV3 declaration. Side panel UI, auto-injected content script, 4 keyboard shortcuts (Alt+Shift+S/V/Q/R), permissions: `tts`, `storage`, `scripting`, `webNavigation`, `sidePanel`. |
| `background.js` | Service worker. Opens side panel on toolbar click. Maintains in-memory `extractionCache` (tabId → pageData + timestamp). Handles `onUpdated`, `onHistoryStateUpdated` (SPA), `onActivated`, `onRemoved`. Implements 3-tier CONTENT_MUTATED debouncing. Relays `target:'content'` messages to active tab. Handles FETCH_PREVIEW (hidden tab). Re-injects content.js on install/update. |
| `tabs.js` | CRUD helpers for `chrome.storage.session` (tab state). Exports `getTabState`, `setTabState`, `clearTabState`. `initTabListeners` is imported but not called — tab events handled in background.js directly. |
| `content.js` | IIFE injected into pages. Guards double-injection with `window.__screenAgentInjected`. Extracts `pageData`: headings, landmarks, links (light + shadow), forms, contact info, key actions, interactive elements, text segments. MutationObserver → `CONTENT_MUTATED` (debounced 1.5 s, throttled 5 s). Handles EXTRACT_PAGE, SCROLL_TO_XPATH, ACTIVATE_ELEMENT, WRITE_LIVE_REGION, ACTIVATE_VOICE, PING. |
| `llm.js` | WebLLM wrapper. `initEngine`: checks WebGPU, reads `modelId` (`null`=no GPU, `undefined`=setup not run, string=model name). Exports `generateOutline`, `answerQuestion`, `generateLinkPreview`, `routeUtterance`. Heuristic fallback on any LLM failure. `routeUtterance` uses native tool_calls for Hermes models, manual `<function>` tag parsing for Llama. Segment retrieval = keyword overlap scoring. |
| `tts.js` | `chrome.tts` wrapper. `speak()` always stops before speaking (never queues). Pause = stop + store; Resume = re-speak from top (Chrome limitation). `announce()` bypasses pause state. |
| `asr.js` | `webkitSpeechRecognition` wrapper. Single-shot, English, interim results. New object per `startListening()` call. |
| `sidepanel.js` | Full UI controller (~1900 lines). Boot → setup flow (5 steps) or normal panel. Page Map tab + Q&A tab. Manages `_ttsEnabled` / SR mode, `_answerRecentlySpoken` guard, `_tabSwitching` guard, stale banner, per-tab session state. |
| `vite.config.js` | Multi-entry Vite build (sidepanel.html + background.js). `minify: false`. Copies manifest + icons to dist. |
| `vite.content.config.js` | Separate IIFE build for content.js (inlineDynamicImports: true). |

---

### Data Flow: Voice Q&A (Primary BLV Path)

```
Alt+Shift+V or mic button
  → background.js: commands.onCommand('activate-voice')
  → content.js: ACTIVATE_VOICE relay back up
  → background.js: relay to side panel
  → sidepanel.js: btnVoice.click() → startListening()
  → asr.js: webkitSpeechRecognition → onresult → isFinal=true → sendQuestion()

sendQuestion():
  1. Question-shape check (regex: what/where/how/…)
  2. NAV_PATTERNS check ("go to X") → heading/element/link match → jumpToXPath / activateElementViaContent
  3. routeUtterance(utterance, primary_elements, history)
       → Hermes models: native tool_calls API
       → Llama: manual <function> tag prompt
       → returns { tool: 'activate_element' | 'describe_page' | null }
  4. activate_element → activateElementViaContent → ACTIVATE_ELEMENT → content.js → click/navigate
  5. describe_page → answerQuestion(question, pageData, history)
       → infoCard fast-path (instructor fields)
       → retrieveSegments (keyword overlap)
       → engine.chat.completions.create(SYSTEM_QA + context + question)
       → returns { answer, sourceText, sourceXPath }
  → appendMsg('assistant', answer)
  → speak(answer) or announceToSR(answer) depending on _ttsEnabled
  → saveTabState(currentTabId, {...})
```

### Data Flow: Page Load

```
Page loads (onUpdated status='complete')
  → background.js: analyzeTab(tabId, 'page_loaded')
    → isExtractableUrl check
    → cache hit? → PAGE_UPDATED fromCache:true
    → executeScript content.js → wait 300ms → EXTRACT_PAGE (3 retries)
    → update extractionCache
    → PAGE_UPDATED with reason
  → sidepanel.js: handlePageUpdated()
    → getPageSignature() deduplicate check
    → renderOutline() → generateOutline() (LLM or heuristic)
    → renderNavPanel()
    → speak(gistLine) or announceToSR(gistLine)
```

---

### 2-Week Study Plan

| Day | Concept |
|-----|---------|
| 1 | Chrome MV3 anatomy — manifest, two Vite configs, why IIFE vs module |
| 2 | Service worker lifecycle — background.js top-to-bottom, memory vs session storage |
| 3 | Content script injection — IIFE guard, executeScript, re-injection on update |
| 4 | DOM extraction light DOM — extractPageStructure, site profiles, getPrimaryContentRoot |
| 5 | Shadow DOM traversal — walkAll, pierceShadowDOM, Brightspace shadow pierce pass |
| 6 | Chrome message passing — ACTIVATE_ELEMENT trace end-to-end, `return true` for async |
| 7 | TTS system — speak/announce/safeAnnounce/announceToSR, pause simulation |
| 8 | ASR pipeline — asr.js, interim results, new SR object per session |
| 9 | SR mode — `_ttsEnabled`, inert, announceToSR, appendMsg focus |
| 10 | WebLLM init — initEngine, modelId null/undefined/string semantics, GPU adapter |
| 11 | LLM inference — generateOutline, answerQuestion, retrieveSegments scoring |
| 12 | Intent routing — routeUtterance, Hermes vs Llama, destructive-label gate |
| 13 | Stale / mutation system — 3-tier CONTENT_MUTATED, handlePageUpdated, getPageSignature |
| 14 | Per-tab state — saveTabState, restoreOutline, TAB_SWITCHED handler, full tab-switch flow |

---

### Top 3 Risks for the User Study

**Risk 1: `safeAnnounce` cuts off a spoken LLM answer**
`_answerRecentlySpoken` silences `safeAnnounce` for 8 seconds. If `answerQuestion` takes longer than 8 s (common on 1B under GPU load), the "Page map ready" announcement fires while TTS is still reading the answer. `announce()` calls `chrome.tts.stop()` unconditionally, interrupting mid-sentence. BLV users lose the tail of the answer with no way to replay it.
*Files:* `sidepanel.js:safeAnnounce`, `sidepanel.js:renderNavPanel`, `tts.js:announce`

**Risk 2: `ACTIVATE_ELEMENT` silently fails on Brightspace shadow elements**
After a Brightspace SPA re-render, custom elements (`d2l-menu-item`, `d2l-dropdown`) are re-created without their `data-screen-agent-id` attributes. The text-match fallback in `resolveActivationTarget` is ambiguous when labels repeat. The user hears "Opening…" from the panel, but the page does nothing. This is the most disorienting failure mode for BLV users.
*Files:* `content.js:resolveActivationTarget`, `sidepanel.js:activateElementViaContent`

**Risk 3: WebLLM engine crashes mid-session without user notification**
If the GPU OOMs or crashes after `engineStatus='ready'`, every `engine.chat.completions.create` call throws and falls back silently to heuristic mode. Study sessions on lower-spec BMCC machines could run in degraded heuristic mode the entire time, confounding study data. There is no runtime re-init or participant-visible indicator that the LLM has dropped out.
*Files:* `llm.js:answerQuestion`, `llm.js:generateOutline`, `llm.js:routeUtterance`
