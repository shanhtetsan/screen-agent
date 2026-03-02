# Screen Agent 🎙

**Local, voice-first conversational web navigation for blind and low-vision users.**

Screen Agent is a Chrome extension that turns any web page into a conversationally navigable interface — without sending your data anywhere. It runs a language model directly in your browser using WebGPU.

---

## Features

| Feature | What it does |
|---|---|
| **Outline** | Builds a page summary + structured heading map. Click any section to jump there. |
| **Q&A** | Ask any question about the page in text or by voice. Answers cite the source section so you can jump to it. |
| **Navigate** | Lists all landmarks, headings, and links as clickable chips for rapid navigation. |
| **Voice input** | Press the microphone button to ask questions hands-free. |
| **Text-to-speech** | All answers are read aloud automatically. |
| **Fully local** | The LLM runs in your browser via WebGPU — no data leaves your device. Falls back to a heuristic mode if WebGPU is unavailable. |

---

## Requirements

- **Google Chrome** (version 113 or later)
- A GPU that supports **WebGPU** (most modern laptops/desktops from ~2019 onwards)
  - Check: open `chrome://gpu` and look for "WebGPU: Enabled"
- ~2 GB of free disk space (for the model cache on first run)

---

## Requirements

- **Node.js** 18 or later — [download here](https://nodejs.org)
- **Google Chrome** 113+
- A GPU with **WebGPU** support (most laptops/desktops from ~2019 onwards)
  - Verify: open `chrome://gpu` → look for "WebGPU: Enabled"

---

## Installation (Developer Mode)

Because this is not yet on the Chrome Web Store, you build and load it manually. This takes about 2 minutes the first time.

### Step 1 — Build the extension

Open a terminal in the `screen-agent` folder and run:

```bash
npm install        # downloads WebLLM and Vite (~200 MB)
npm run build      # bundles everything into the dist/ folder
```

You should see a `dist/` folder appear when it's done.

### Step 2 — Load into Chrome

1. Open Chrome and go to:
   ```
   chrome://extensions
   ```

2. Turn on **Developer mode** (toggle, top-right corner).

3. Click **"Load unpacked"**.

4. Select the **`dist/`** folder inside `screen-agent/` — **not** the root folder.

5. The Screen Agent icon (purple) will appear in your Chrome toolbar.
   - If you don't see it, click the 🧩 puzzle-piece icon → pin Screen Agent.

> **After any code changes**, run `npm run build` again and click the 🔄 refresh icon on the extension card at `chrome://extensions`.

---

## First Use

1. Navigate to any web page.
2. Click the Screen Agent toolbar icon.
3. The extension will start downloading the local language model (~1.5 GB) **on first launch only**. A progress bar shows the download. Subsequent opens are instant.
4. Click **"Analyse page"** on the Outline or Navigate tab to scan the current page.
5. Switch to the **Q&A** tab and type or speak a question.

---

## How it works

```
Web page
  └─ content.js extracts DOM / accessibility tree
       └─ headings, landmarks, links, text segments
            └─ popup.js sends to llm.js
                 └─ WebLLM runs Llama-3.2-1B locally via WebGPU
                      └─ outline, gist, grounded Q&A answers
                           └─ chrome.tts speaks the answer aloud
```

---

## File Structure

```
screen-agent/
├── package.json           ← Build config (run npm install here)
├── vite.config.js         ← Bundles src/ + WebLLM → dist/
├── manifest.json          ← Extension config (copied to dist/ on build)
├── popup.html             ← UI template (copied to dist/ on build)
├── icons/                 ← Toolbar icons
├── src/
│   ├── popup.js           ← Main UI controller
│   ├── content.js         ← Injected into pages — extracts structure
│   ├── background.js      ← Service worker — routes messages
│   ├── llm.js             ← WebLLM wrapper (outline + Q&A)
│   ├── tts.js             ← Text-to-speech helper
│   └── asr.js             ← Speech recognition helper
└── dist/                  ← Built output — load THIS folder in Chrome
    ├── manifest.json
    ├── popup.html
    ├── popup.js           ← Bundled (includes WebLLM)
    ├── background.js
    ├── content.js
    └── icons/
```

---

## Heuristic fallback mode

If your device doesn't support WebGPU, Screen Agent falls back to a heuristic mode:
- **Outline**: built directly from the page's heading structure.
- **Q&A**: returns the page segment with the most keyword overlap to your question.
- Navigate and jump-to-source work identically.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `npm run build` fails | Make sure Node.js 18+ is installed: `node --version` |
| "Cannot find module" error after build | Delete `node_modules/` and re-run `npm install` |
| "Failed to extract page content" | Refresh the page, then re-open Screen Agent |
| Model loading stuck at 0% | Check that WebGPU is enabled at `chrome://gpu` |
| No voice input | Chrome requires microphone permission — allow it when prompted |
| TTS not speaking | Check your system volume; TTS uses Chrome's built-in engine |
| Extension not appearing | Go to `chrome://extensions`, make sure it's enabled and points at `dist/` |
| Changes not taking effect | Run `npm run build` then click 🔄 on the extension card |

---

## Privacy

- **No data is sent to any server.** The LLM runs entirely in your browser.
- Page text is processed locally and never leaves your device.
- The model is cached by your browser after the first download.

---

## Roadmap (from the research proposal)

- [ ] Form filling support (Phase 2)
- [ ] Undo / confirmation for navigation actions
- [ ] Verbosity controls (short / medium / long summaries)
- [ ] Multilingual support
- [ ] Keyboard-only mode (no voice required)
- [ ] Braille display integration

---

## Acknowledgements

Built as part of the *Screen Agent* accessibility research project.  
Powered by [WebLLM](https://webllm.mlc.ai/) and [Llama 3.2](https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/).
