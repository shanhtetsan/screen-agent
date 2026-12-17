# Screen Agent

**Local, voice-first conversational web navigation for blind and low-vision users.**

Screen Agent is a Chrome extension that turns any web page into a conversationally
navigable interface — without sending your data anywhere. It runs a language model
directly in your browser using WebGPU.

---

## How it's built

```mermaid
flowchart LR
    U([User asks by voice or text]) --> SP
    subgraph SP [Side panel · React + TypeScript]
        C[Components] --- S[(Zustand store)]
        H[Hooks: useLoop, useVoice] --- S
    end
    SP -->|task| L[Agent loop<br/>plain TypeScript]
    L -->|page + task| M[Qwen2.5-3B<br/>runs in the browser]
    M -->|JSON action| V{Check it<br/>parse · repair · Zod}
    V -->|click / type / scroll| CS[Content script]
    CS <--> P[Web page]
    CS -->|result + numbered elements| L
```

- **UI:** React + TypeScript (strict). 17 components, one Zustand store, and custom hooks
  (`useLoop`, `useVoice`, `useAnnounce`, `useTabHistory`, …).
- **Agent loop:** plain TypeScript in `src/agent/`, kept out of React so it can be tested on its own.
  Each step reads the page, asks the model for one action, runs it, and checks the result.
- **Model output:** the model replies in JSON. It is parsed strictly, repaired if slightly broken,
  then validated with Zod before anything runs.
- **Page access:** the content script gives the model a numbered list of elements; the model
  picks a number, never touching the page directly.
- **Tests:** 700+ unit tests.

---

## Features

| Feature | What it does |
|---|---|
| **Page Map** | Builds a page summary + structured map showing key actions, forms, contact info, interactive elements, and content links. Click any section to jump there. |
| **Q&A** | Ask any question about the page in text or by voice. Answers cite the source section so you can jump to it. |
| **Voice input** | Press the microphone button (or Alt+Shift+Q) to ask questions hands-free. |
| **Text-to-speech** | All answers are read aloud automatically using Chrome's built-in TTS engine. |
| **SR mode** | Companion mode for users already running a screen reader. Silences Screen Agent's voice and delivers answers through the screen reader's native engine instead. |
| **Fully local** | The LLM runs in your browser via WebGPU — no data leaves your device. Falls back to a heuristic mode if WebGPU is unavailable. |

---

## Requirements

- **Google Chrome** 113 or later
- A GPU with **WebGPU** support (most laptops/desktops from ~2019 onwards)
  - Verify: open `chrome://gpu` → look for "WebGPU: Enabled"
- ~2 GB of free disk space (for the model cache on first run)

---

## Installation

The extension is not yet on the Chrome Web Store. Follow the steps below to
install it in Developer Mode — no coding required.

### Step 1 — Download the extension

Click **Code → Download ZIP** on this page, then unzip it anywhere on your computer.

The `dist/` folder inside the ZIP is a pre-built, ready-to-load copy of the
extension. **No build step is needed.**

### Step 2 — Load into Chrome

1. Open Chrome and go to:
   ```
   chrome://extensions
   ```

2. Turn on **Developer mode** (toggle, top-right corner).

3. Click **"Load unpacked"**.

4. Select the **`dist/`** folder inside the unzipped `screen-agent` folder —
   not the root folder.

5. The Screen Agent icon (purple) will appear in your Chrome toolbar.
   - If you don't see it, click the 🧩 puzzle-piece icon → pin Screen Agent.

---

## First Use

1. Navigate to any web page.
2. Click the Screen Agent toolbar icon to open the side panel.
3. A 5-step setup wizard runs on first launch (microphone permission, speech rate,
   WebGPU check). It takes about one minute.
4. After setup, Screen Agent automatically analyzes the current page and reads a
   short summary aloud.
5. Switch to the **Q&A** tab and type or speak a question.

---

## SR Mode

SR mode is designed for users who already run a screen reader (JAWS, NVDA,
VoiceOver). It prevents Screen Agent's Chrome TTS voice from overlapping with the
screen reader's native speech.

**How to enable:**
1. Click the microphone icon button in the top-right corner of the side panel to
   enable SR mode. The button turns violet when active.
2. Start your screen reader if it is not already running.
3. Press **Alt+Shift+Q** (or click the microphone button in the Q&A tab) to ask a
   question.
4. Screen Agent writes the answer to a live region inside the side panel. Your
   screen reader reads it aloud using its own voice.

**In SR mode:**
- Screen Agent's TTS is fully silenced.
- The side panel body is marked `inert` so Tab navigation does not land inside it
  — navigate the panel with your screen reader's reading cursor.
- When an answer arrives, focus moves to the answer bubble so your screen reader
  announces it immediately.

---

## How it works

```
Web page
  └─ content.js extracts DOM + shadow DOM
       └─ headings, landmarks, links, interactive elements, text segments
            └─ sidepanel.js sends to llm.js
                 └─ WebLLM runs Llama-3.2 locally via WebGPU
                      └─ outline, gist, grounded Q&A answers
                           └─ chrome.tts speaks the answer aloud
                              (or live region for SR mode)
```

---

## Heuristic fallback mode

If your device doesn't support WebGPU, Screen Agent falls back to a heuristic mode:
- **Page Map**: outline built directly from the page's heading structure.
- **Q&A**: returns the page segment with the most keyword overlap to your question.
- Navigate and jump-to-source work identically.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "Could not read this page" | Refresh the page, then re-open Screen Agent |
| Model loading stuck at 0% | Check that WebGPU is enabled at `chrome://gpu` |
| No voice input | Chrome requires microphone permission — allow it during setup |
| TTS not speaking | Check system volume; TTS uses Chrome's built-in engine |
| Extension not appearing | Go to `chrome://extensions`, make sure it's enabled and points at `dist/` |
| Page Map empty after tab switch | Click the refresh icon; content may have loaded after the panel opened |

---

## Building from source

If you want to modify the code, you'll need **Node.js 18+**.

```bash
npm install        # downloads WebLLM and Vite (~200 MB)
npm run build      # bundles everything into the dist/ folder
```

Then reload the extension at `chrome://extensions` by clicking the refresh icon.

### File structure

```
screen-agent/
├── manifest.json              Extension config
├── vite.config.js             Bundles sidepanel + background → dist/
├── vite.content.config.js     Bundles content.js as IIFE → dist/
├── package.json
├── pages/
│   └── sidepanel.html         Side panel UI (setup flow + normal panel)
├── icons/                     Toolbar icons
├── src/
│   ├── agent/
│   │   └── llm.js             WebLLM wrapper (outline + Q&A + link preview)
│   ├── background/
│   │   ├── background.js      Service worker — routing, analysis, SPA tracking
│   │   └── tabs.js            Tab state helpers (chrome.storage.session)
│   ├── core/
│   │   ├── content.js         Injected into pages — extracts structure + shadow DOM
│   │   ├── tts.js             Text-to-speech helper
│   │   └── asr.js             Speech recognition helper
│   ├── ui/
│   │   └── sidepanel.js       Main UI controller
│   └── styles/style.css       Tailwind v4 dark theme
└── dist/                      Built output — load THIS folder in Chrome
```

---

## Privacy

- **No data is sent to any server.** The LLM runs entirely in your browser.
- Page text is processed locally and never leaves your device.
- The model is cached by your browser after the first download.

---

## Roadmap

- [x] Shadow DOM traversal (Brightspace, custom elements)
- [x] SR mode (screen reader companion mode)
- [x] Brightspace course extraction (home page, SPA navigation)
- [ ] Form filling support
- [ ] Undo / confirmation for navigation actions
- [ ] Verbosity controls (short / medium / long summaries)
- [ ] Multilingual support
- [ ] Braille display integration

---

## Acknowledgements

Built as part of the *Screen Agent* accessibility research project at BMCC
(Borough of Manhattan Community College).
Powered by [WebLLM](https://webllm.mlc.ai/) and [Llama 3.2](https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/).
