// sidepanel.js — main controller for the Screen Agent Side Panel UI
// Primary (and only) UI surface. Handles per-tab state persistence and tab-switch awareness.
// State is saved to chrome.storage.session after every analysis and Q&A turn.

import { initEngine, generateOutline, answerQuestion, getEngineStatus, generateLinkPreview } from '../agent/llm.js';
import { speak, stop as ttsStop, pause as ttsPause, resume as ttsResume, isPaused, isSpeaking, loadPrefs, setRate, announce } from '../core/tts.js';
import { init as asrInit, startListening, stopListening, isActive as asrIsActive } from '../core/asr.js';
import { write } from 'node:fs';
// ── DOM refs ──────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

const modelBadge      = $('model-badge');
const modelStatus     = $('model-status');
const progressFill    = $('progress-fill');
const loadLabelText   = $('load-label-text');
const loadPct         = $('load-pct');

const tabs            = document.querySelectorAll('.tab');

const pageMapEmpty    = $('page-map-empty');
const pageMapContent  = $('page-map-content');

const chatLog         = $('chat-log');
const chatInput       = $('chat-input');
const btnSend         = $('btn-send');
const btnVoice        = $('btn-voice');
const voiceStatus     = $('voice-status');
const voiceTranscript = $('voice-transcript');

// ── State ─────────────────────────────────────────────────────────────────────
let pageData    = null;   // extracted page structure
let chatHistory = [];     // { role, content }[]
let currentTabId = null;  // active Chrome tab id — set during boot
let _previewPending = null;    // { url, linkText } when waiting for user choice
let _previewKeyListener = null; // cleanup fn for keyboard handler
let _pendingPageData = null;   // PAGE_UPDATED data held until user clicks Refresh
let _analysisTimeout = null;
let _lastRenderedSignature = null;
let _lastOutlineLines = []; // LLM-parsed outline lines from last render
let _lastGistLine = '';     // LLM-parsed gist from last render

let _ttsEnabled = true; 
let _outlineFromLLM = false; // true only when LLM generated the outline

const ANALYSIS_TIMEOUT_MS = 8000;



function setupTTSControls() {

  const btnPause   = document.getElementById('btn-tts-pause');
  const iconPause  = document.getElementById('icon-pause');
  const iconResume = document.getElementById('icon-resume');
  const speedSlider = document.getElementById('tts-speed');
  const speedLabel  = document.getElementById('tts-speed-label');
  const btnSRMode  = document.getElementById('btn-sr-mode');
  let _rateDebounce = null; // prevent TTS restart on every px of slider drag

//helper function

function syncPauseBtn() {
  if(isPaused()) {
    iconPause.classList.add('hidden');
    iconResume.classList.remove('hidden');
    btnPause.setAttribute('aria-label', 'Resume speaking');
}  else {
  iconPause.classList.remove('hidden');
  iconResume.classList.add('hidden');
  btnPause.setAttribute('aria-label', 'Pause speaking');
}
}

  const btnStop = document.getElementById('btn-tts-stop');
  btnStop?.addEventListener('click', () => {
    ttsStop();
    syncPauseBtn();
    announce('Stopped.', 'assertive');
  });

 btnPause.addEventListener('click', () => {
  // Nothing active — just reset icon and bail
  if (!isPaused() && !isSpeaking()) {
    syncPauseBtn(); // snaps icon back to pause state
    return;
  }

  if (isPaused()) {
    ttsResume();
    iconPause.classList.remove('hidden');
    iconResume.classList.add('hidden');
    btnPause.setAttribute('aria-label', 'Pause speaking');
  } else {
    ttsPause();
    iconPause.classList.add('hidden');
    iconResume.classList.remove('hidden');
    btnPause.setAttribute('aria-label', 'Resume speaking');
  }
});

  speedSlider.addEventListener('input', () => {
    const val = parseFloat(speedSlider.value);
    speedLabel.textContent = val.toFixed(1) + '×';
    speedLabel.setAttribute("aria-valuetext",val.toFixed(1) + " times");

    // Debounce rate changes to avoid overwhelming TTS engine
    clearTimeout(_rateDebounce);
    _rateDebounce  = setTimeout(() => {
      setRate(val);
      chrome.storage.local.set({ tts_rate: val });
    }, 300); // wait 300ms after user stops dragging before applying new rate

  });

  // Screen reader mode toggle
  btnSRMode.addEventListener('click', () => {
    _ttsEnabled = !_ttsEnabled;
    chrome.storage.local.set({ srMode: !_ttsEnabled });
    
    if (!_ttsEnabled) {
      // Screen reader mode ON (TTS disabled)
      ttsStop();
      syncPauseBtn();
      btnSRMode.blur();
      $('normal-panel').setAttribute('inert',''); // hide non-essential UI from screen readers
      btnSRMode.classList.add('bg-violet-600', 'text-white', 'border-violet-600');
      btnSRMode.classList.remove('text-slate-400', 'hover:bg-violet-950', 'hover:text-violet-400');
      btnSRMode.setAttribute('aria-label', 'Enable Screen Agent voice');
      setTimeout(() => announce('Screen reader mode on. Screen Agent voice disabled.', 'assertive'), 50);
    } else {
      // Screen reader mode OFF (TTS enabled)
      syncPauseBtn();
      $('normal-panel').removeAttribute('inert');
      btnSRMode.classList.remove('bg-violet-600', 'text-white', 'border-violet-600');
      btnSRMode.classList.add('text-slate-400', 'hover:bg-violet-950', 'hover:text-violet-400');
      btnSRMode.setAttribute('aria-label', 'Enable screen reader mode');
      announce('Screen Agent voice enabled.', 'assertive');


      const gist = pageData?.gist || pageData?.title;
      if(gist) setTimeout(() => speak(gist), 2000);
    }
  });

  // Set initial aria-label
  btnSRMode.setAttribute('aria-label', 'Enable screen reader mode');

  chrome.storage.local.get('tts_rate', (prefs) => {
    if (prefs.tts_rate) {
      speedSlider.value = prefs.tts_rate;
      speedLabel.textContent = parseFloat(prefs.tts_rate).toFixed(1) + '×';
      speedSlider.setAttribute("aria-valuetext",parseFloat(prefs.tts_rate).toFixed(1)+"times");
    }
  });
}

// ── Stale banner ──────────────────────────────────────────────────────────────
function showStaleBanner(onRefresh) {
  hideStaleBanner();

  const banner = document.createElement('div');
  banner.id = 'stale-banner';
  banner.setAttribute('aria-live', 'polite');
  banner.setAttribute('role', 'status');
  banner.className = 'flex items-center justify-between gap-2 px-3 py-2 text-xs text-slate-300 bg-[#1e1e1e] border-b border-[#333] mb-1';
  banner.innerHTML = `
    <span>Page content has changed. Refresh to update.</span>
    <div class="flex items-center gap-1">
      <button id="stale-refresh-btn" class="px-2 py-1 rounded bg-violet-700 text-white text-xs hover:bg-violet-600 focus:outline-none focus:ring-2 focus:ring-violet-500" aria-label="Refresh page analysis">Refresh</button>
      <button id="stale-dismiss-btn" class="px-2 py-1 rounded text-slate-400 hover:text-white focus:outline-none" aria-label="Dismiss">✕</button>
    </div>
  `;

  const tabsEl = tabs[0]?.parentElement;
  if (tabsEl?.parentElement) tabsEl.parentElement.insertBefore(banner, tabsEl);

  banner.querySelector('#stale-refresh-btn').addEventListener('click', () => {
    hideStaleBanner();
    if (onRefresh) onRefresh();
  });
  banner.querySelector('#stale-dismiss-btn').addEventListener('click', () => hideStaleBanner());
  banner.addEventListener('keydown', e => { if (e.key === 'Escape') hideStaleBanner(); });
  banner.querySelector('#stale-refresh-btn').focus();
}

function hideStaleBanner() {
  document.getElementById('stale-banner')?.remove();
  _pendingPageData = null;
}

// ── Setup flow ────────────────────────────────────────────────────────────────
// Ported from the former first-run.js, adapted for inline side-panel display.
// Uses chrome.tts directly (not the tts.js wrapper) so onEnd callbacks work.

const _setupState = { currentStep: 0, selectedRate: 1.0, ttsRate: 1.0 };

function setupSpeak(text, { rate, onEnd } = {}) {
  chrome.tts.speak(text, {
    rate: rate ?? _setupState.ttsRate,
    onEvent(e) { if (onEnd && (e.type === 'end' || e.type === 'error')) onEnd(); },
  });
  const mirror = $('setup-tts-mirror');
  if (mirror) {
    requestAnimationFrame(() => {
      mirror.textContent = '';
      requestAnimationFrame(() => { mirror.textContent = text; });
    });
  }
}

async function setupGoToStep(n) {
  const steps = document.querySelectorAll('#setup-flow .setup-step');
  const dots  = document.querySelectorAll('#setup-flow .step-dot');

  steps.forEach((s, i) => s.classList.toggle('hidden', i !== n));
  dots.forEach((d, i) => {
    if (i === n) d.setAttribute('aria-current', 'step');
    else         d.removeAttribute('aria-current');
  });
  _setupState.currentStep = n;

  // Focus the primary button in the new step after layout settles
  setTimeout(() => {
    const step = steps[n];
    const target = step?.querySelector('button:not([hidden]), input[type="radio"]');
    target?.focus();
  }, 50);

  if (n === 0) {
    setupSpeak('Welcome to Screen Agent. This short setup takes about one minute. Press Enter or click Begin setup to start.');
  } else if (n === 1) {
    setupSpeak('Step 1: Microphone access. Chrome will ask for microphone permission. Please select Allow.');
    setupMicStep();
  } else if (n === 2) {
    setupSpeak('Step 2: Speech rate. Use arrow keys to choose a speed, then press Confirm speed.');
    setupRateStep();
  } else if (n === 3) {
    setupSpeak('Step 3: System check. Checking whether your device supports the on-device AI model.');
    setupSystemCheckStep();
  } else if (n === 4) {
    setupSpeak('Setup complete. Screen Agent is ready to use.');
    setupReadyStep();
  }
}

function setupMicStep() {
  const statusEl = $('setup-mic-status');
  const retryBtn = $('setup-btn-mic-retry');
  const skipBtn  = $('setup-btn-mic-skip');

  skipBtn.addEventListener('click', () => {
    chrome.storage.local.set({ micGranted: false });
    setupGoToStep(2);
  }, { once: true });

  function requestMic() {
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then(stream => {
        stream.getTracks().forEach(t => t.stop());
        chrome.storage.local.set({ micGranted: true });
        statusEl.textContent = 'Microphone access granted.';
        setupSpeak('Microphone access granted. Moving on.');
        setTimeout(() => setupGoToStep(2), 1800);
      })
      .catch(() => {
        chrome.storage.local.set({ micGranted: false });
        statusEl.textContent = 'Microphone access denied.';
        setupSpeak('Microphone access was denied. Press Retry microphone to try again, or Continue without microphone to skip.');
        retryBtn.hidden = false;
        setTimeout(() => retryBtn.focus(), 50);
        retryBtn.addEventListener('click', () => {
          retryBtn.hidden = true;
          statusEl.textContent = '';
          requestMic();
        }, { once: true });
      });
  }
  requestMic();
}

function setupRateStep() {
  const fieldset   = $('setup-rate-fieldset');
  const confirmBtn = $('setup-btn-rate-confirm');
  const radios     = [...document.querySelectorAll('input[name="setup-rate"]')];

  const checked = radios.find(r => r.checked);
  if (checked) _setupState.selectedRate = parseFloat(checked.value);

  radios.forEach(radio => {
    radio.addEventListener('change', () => {
      _setupState.selectedRate = parseFloat(radio.value);
      setupSpeak('Like this speed?', { rate: _setupState.selectedRate });
    });
  });

  fieldset.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); confirmRate(); }
  });

  confirmBtn.addEventListener('click', confirmRate, { once: true });

  function confirmRate() {
    _setupState.ttsRate = _setupState.selectedRate;
    chrome.storage.local.set({ speechRate: _setupState.selectedRate, tts_rate: _setupState.selectedRate });
    setupSpeak('Speech rate saved.', { rate: _setupState.ttsRate });
    setTimeout(() => setupGoToStep(3), 1200);
  }
}

async function setupSystemCheckStep() {
  const statusEl = $('setup-system-status');
  const THREE_GB  = 3 * 1024 ** 3;
  const MODEL_3B  = 'Llama-3.2-3B-Instruct-q4f32_1-MLC';
  const MODEL_1B  = 'Llama-3.2-1B-Instruct-q4f32_1-MLC';
  let modelId, announcement;

  if (!navigator.gpu) {
    modelId = null;
    statusEl.textContent = 'No WebGPU support. Screen Agent will use heuristic mode.';
    announcement = 'System check complete. Your device does not support WebGPU. Screen Agent will use heuristic mode without the AI model.';
  } else {
    const adapter = await navigator.gpu.requestAdapter().catch(() => null);
    if (!adapter) {
      modelId = null;
      statusEl.textContent = 'WebGPU adapter unavailable. Using heuristic mode.';
      announcement = 'System check complete. A WebGPU adapter could not be found. Screen Agent will use heuristic mode.';
    } else if (adapter.limits.maxBufferSize >= THREE_GB) {
      modelId = MODEL_3B;
      statusEl.textContent = `Capable GPU detected. Will use the 3B model.`;
      announcement = 'System check complete. Capable GPU detected. Screen Agent will use the 3 billion parameter model for best results.';
    } else {
      modelId = MODEL_1B;
      statusEl.textContent = `GPU detected. Will use the 1B model.`;
      announcement = 'System check complete. GPU detected. Screen Agent will use the 1 billion parameter model.';
    }
  }

  chrome.storage.local.set({ modelId });
  setupSpeak(announcement, { onEnd: () => setupGoToStep(4) });
}

function setupReadyStep() {
  chrome.storage.local.set({ setupComplete: true });
  const countdownEl = $('setup-countdown');
  let seconds = 5;
  countdownEl.textContent = `Starting in ${seconds}…`;
  const timer = setInterval(() => {
    seconds -= 1;
    if (seconds <= 0) {
      clearInterval(timer);
      countdownEl.textContent = 'Starting…';
      // Transition from setup to normal panel
      $('setup-flow').hidden = true;
      initNormalPanel();
    } else {
      countdownEl.textContent = `Starting in ${seconds}…`;
    }
  }, 1000);
}

function startSetupFlow() {
  $('setup-btn-begin').addEventListener('click', () => setupGoToStep(1), { once: true });
  setupGoToStep(0);
}

// ── Normal panel init ─────────────────────────────────────────────────────────
function initNormalPanel() {
  $('normal-panel').hidden = false;
  setupTabs();
  setupTTSControls();
  setupChatPanel();
  startModelLoad();

  // Load screen reader mode preference
  chrome.storage.local.get('srMode', (result) => {
    if (result.srMode) {
      _ttsEnabled = false;
      const btnSRMode = document.getElementById('btn-sr-mode');
      if (btnSRMode) {
        btnSRMode.classList.add('bg-violet-600', 'text-white', 'border-violet-600');
        btnSRMode.classList.remove('text-slate-400', 'hover:bg-violet-950', 'hover:text-violet-400');
        btnSRMode.setAttribute('aria-label', 'Enable Screen Agent voice');
        setTimeout(() => announce('Screen reader mode on. Screen Agent voice disabled.', 'assertive'), 300);
      }
    }
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    currentTabId = tabs[0]?.id ?? null;
  });

  requestCurrentPageAnalysis();
}

// ── Boot ──────────────────────────────────────────────────────────────────────
(async () => {
  await loadPrefs();

  // Always register the message listener (needed whether in setup or normal mode)
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'PAGE_UPDATED' && msg.pageData) {
      clearAnalysisTimeout();
      handlePageUpdated(msg.pageData, {
        fromCache: !!msg.fromCache,
        shouldSpeak: !msg.fromCache,
      });
      return;
    }

    if (msg.type === 'PAGE_STALE') {
      if (pageData) {
        showStaleBanner(() => {
          requestCurrentPageAnalysis({ silent: true });
        });
      }
      return;
    }

    if (msg.type === 'ANALYSIS_FAILED') {
      clearAnalysisTimeout();
      // Extraction failed after retries — surface a useful message in the outline empty state
      if (pageMapEmpty) {
        const p = pageMapEmpty.querySelector('p');
        if (p) p.textContent = 'Could not read this page. Try refreshing and reopening the panel.';
      }
      return;
    }

    if(msg.type === 'ACTIVATE_VOICE') {
      btnVoice.click(); // reuse existing toggle logic
      return;
    }

    if (msg.type !== 'TAB_SWITCHED') return;

    // Stop any active voice recording before switching tab state
    if (asrIsActive()) {
      stopListening();
      btnVoice.classList.remove('active', 'bg-red-500', 'text-white', 'border-red-500');
      btnVoice.setAttribute('aria-label', 'Start voice input');
      voiceStatus.classList.add('hidden');
    }

if (msg.type === 'TAB_SWITCHED') {
  currentTabId = msg.tabId;

  // Always check session storage — extraction cache unreliable after SW restart
  chrome.storage.session.get(`tab_${msg.tabId}`, (result) => {
    const saved = result[`tab_${msg.tabId}`];

    if (saved?.pageData || saved?.chatHistory?.length) {
      pageData    = saved.pageData    ?? null;
      chatHistory = saved.chatHistory ?? [];
      restoreOutline(saved);
      restoreChatHistory(saved.chatHistory);
      renderNavPanel(true);
      if (_ttsEnabled) speak('Welcome back. This page was analyzed earlier. Your previous conversation is here.');
    } else {
      chatHistory = [];
      _lastGistLine = '';
      _lastOutlineLines = [];
      clearOutline();
      clearChat();
      _lastRenderedSignature = null;
      pageData = null;
      announce('New page detected.', 'polite');
      requestCurrentPageAnalysis({ silent: true });
    }
  });
}




  });

  const { setupComplete } = await chrome.storage.local.get(['setupComplete']);
  if (!setupComplete) {
    $('setup-flow').hidden = false;
    startSetupFlow();
  } else {
    initNormalPanel();
  }
})();

// ── Model loading ─────────────────────────────────────────────────────────────
async function startModelLoad() {
  modelStatus.classList.remove('hidden');

  await initEngine((pct, label) => {
    progressFill.style.width = pct + '%';
    loadLabelText.textContent = label;
    loadPct.textContent = pct + '%';

    if (pct >= 100) {
      setTimeout(() => modelStatus.classList.add('hidden'), 1200);
    }
  });

  const status = getEngineStatus();
if (status === 'ready') {
  modelBadge.textContent = 'local LLM ✓';
  modelBadge.classList.add('ready', '!text-emerald-600', '!border-emerald-200', '!bg-emerald-50');
  if (_ttsEnabled) {
    speak('Screen Agent ready. Local model loaded.', {
      interrupt: true,
      onEnd: () => {
        if (_outlineFromLLM) {
          const gist = pageData?.gist || pageData?.title;
          if (gist && _ttsEnabled) speak(gist);
        }
      }
    });
  }
} else if (status === 'unavailable') {
  modelBadge.textContent = 'heuristic mode';
  if (_ttsEnabled) speak('Screen Agent ready. Using heuristic mode — WebGPU not available.', { interrupt: true });
} else {
  modelBadge.textContent = 'heuristic mode';
}

if (pageData && !_outlineFromLLM) {
  await renderOutline({ shouldSpeak: false });
  renderNavPanel(true);
  const gist = pageData?.gist || pageData?.title;
  if (gist && _ttsEnabled) speak(gist);
}
}



// ── Tab switching ─────────────────────────────────────────────────────────────
function setupTabs() {
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => {
        t.classList.remove('active', 'text-violet-600', 'border-violet-500');
        t.classList.add('text-slate-400', 'border-transparent');
        t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('active', 'text-violet-600', 'border-violet-500');
      tab.classList.remove('text-slate-400', 'border-transparent');
      tab.setAttribute('aria-selected', 'true');

      const panelId = 'panel-' + tab.dataset.panel;
      document.querySelectorAll('.panel').forEach(p => {
        p.classList.remove('active');
        p.classList.add('hidden');
      });
      const activePanel = document.getElementById(panelId);
      activePanel.classList.add('active');
      activePanel.classList.remove('hidden');
    });

    // Keyboard: arrow keys to move between tabs
    tab.addEventListener('keydown', e => {
      const allTabs = [...tabs];
      const idx = allTabs.indexOf(e.currentTarget);
      if (e.key === 'ArrowRight') allTabs[(idx + 1) % allTabs.length].focus();
      if (e.key === 'ArrowLeft')  allTabs[(idx - 1 + allTabs.length) % allTabs.length].focus();
    });
  });
}

// ── Outline panel ─────────────────────────────────────────────────────────────
function setupOutlinePanel() {
  // No manual analyze button — auto-analysis via REQUEST_CURRENT_PAGE on open
}

/**
 * Build the outline DOM from parsed data and attach fresh event listeners.
 * Always call this instead of setting innerHTML directly.
 * @param {string} gistLine
 * @param {string[]} outlineLines  LLM-formatted "- text" lines
 * @param {object[]} headings      pageData.headings for XPath jump matching
 */
function buildOutlineDOM(gistLine, outlineLines, headings) {
  pageMapContent.innerHTML = '';

  if (gistLine) {
    const gistCard = document.createElement('div');
    gistCard.className = 'bg-violet-950 border border-violet-900 border-l-4 border-l-violet-500 rounded-lg px-3 py-2.5 text-sm text-slate-200 leading-relaxed';
    gistCard.innerHTML = `<div class="text-xs font-semibold text-violet-500 uppercase tracking-widest mb-1.5" style="font-family:'IBM Plex Mono',monospace">Page Summary</div>${escHtml(gistLine)}`;
    pageMapContent.appendChild(gistCard);
  }

  if (outlineLines.length > 0) {
    const tree = document.createElement('div');
    tree.className = 'flex flex-col gap-1';

    outlineLines.forEach(line => {
      const isLevel2 = line.startsWith('  -') || line.startsWith('    -');
      const isLevel3 = line.startsWith('      -');
      const level = isLevel3 ? 3 : isLevel2 ? 2 : 1;
      const text = line.replace(/^\s*-\s*/, '').trim();
      if (!text) return;

      const matchHeading = (headings || []).find(h =>
        h.text.toLowerCase().includes(text.toLowerCase().slice(0, 20))
      );

      const item = document.createElement('div');
      item.className = 'flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer hover:bg-[#2a2a2a] border border-transparent hover:border-[#333333] transition-all group';
      item.dataset.level = level;
      item.setAttribute('tabindex', '0');
      item.setAttribute('role', 'button');
      item.setAttribute('aria-label', `Jump to section: ${text}`);
      item.innerHTML = `<span class="w-2 h-2 bg-violet-500 rounded-full flex-shrink-0" aria-hidden="true"></span><span class="text-sm text-slate-200 flex-1 truncate">${escHtml(text)}</span>${matchHeading ? '<span class="text-xs text-slate-600 opacity-0 group-hover:opacity-100" aria-hidden="true">↵</span>' : ''}`;

      if (matchHeading) {
        item.addEventListener('click', () => jumpToXPath(matchHeading.xpath));
        item.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') jumpToXPath(matchHeading.xpath); });
      }

      tree.appendChild(item);
    });

    pageMapContent.appendChild(tree);
  } else if ((headings || []).length > 0) {
    // Fallback: use headings directly if LLM produced no outline lines
    const tree = document.createElement('div');
    tree.className = 'flex flex-col gap-1';
    headings.slice(0, 10).forEach(h => {
      const item = document.createElement('div');
      item.className = 'flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer hover:bg-[#2a2a2a] border border-transparent hover:border-[#333333] transition-all group';
      item.dataset.level = Math.min(h.level, 3);
      item.setAttribute('tabindex', '0');
      item.setAttribute('role', 'button');
      item.setAttribute('aria-label', `Jump to: ${h.text}`);
      item.innerHTML = `<span class="w-2 h-2 bg-violet-500 rounded-full flex-shrink-0" aria-hidden="true"></span><span class="text-sm text-slate-200 flex-1 truncate">${escHtml(h.text)}</span><span class="text-xs text-slate-600 opacity-0 group-hover:opacity-100" aria-hidden="true">↵</span>`;
      item.addEventListener('click', () => jumpToXPath(h.xpath));
      item.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') jumpToXPath(h.xpath); });
      tree.appendChild(item);
    });
    pageMapContent.appendChild(tree);
  }

  pageMapEmpty.style.display = 'none';
  pageMapContent.style.display = 'flex';
}

async function renderOutline({ shouldSpeak = true } = {}) {
  if (!pageData) return;

  const raw = await generateOutline(pageData);
  _outlineFromLLM = getEngineStatus() === 'ready'; // if outline contains LLM-generated content, we'll want to re-render after model load to get the full outline (otherwise we may have rendered too early with a fallback gist-only outline)
  const lines = raw.split('\n');
  let gistLine = '';
  const outlineLines = [];

  for (const line of lines) {
    if (line.startsWith('GIST:')) gistLine = line.replace('GIST:', '').trim();
    else if (line.trim().startsWith('-')) outlineLines.push(line);
  }
  pageData.gist = gistLine; // save one-sentence AI summary for TTS

  // Track parsed outline data at module scope for subsequent saves
  _lastGistLine = gistLine;
  _lastOutlineLines = outlineLines;

  buildOutlineDOM(gistLine, outlineLines, pageData.headings);

  if (currentTabId) {
    saveTabState(currentTabId, {
      url: pageData.url,
      pageData,
      chatHistory,
      outlineLines,
      gistLine
    });
  }

  if (shouldSpeak) {
    if (_ttsEnabled) {speak(gistLine || pageData?.title || 'Page ready.', { interrupt: true })}
    else writeLiveRegion(gistLine || pageData?.title || 'Page ready.'); // for screen reader users in TTS-off mode, still announce new gist via live region updates
  }
}

// ── Q&A / Chat panel ──────────────────────────────────────────────────────────
function setupChatPanel() {
  btnSend.addEventListener('click', sendQuestion);
  chatInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendQuestion();
    }
  });

  // Voice input
  asrInit(
    (transcript, isFinal) => {
      chatInput.value = transcript;
      voiceTranscript.textContent = transcript;
      if (isFinal) {
        voiceStatus.classList.add('hidden');
        sendQuestion();
        stopListening();
        btnVoice.classList.remove('active', 'bg-red-500', 'text-white', 'border-red-500');
        btnVoice.setAttribute('aria-label', 'Start voice input');
      }
    },
    (_result, error) => {
      voiceStatus.classList.add('hidden');
      btnVoice.classList.remove('active', 'bg-red-500', 'text-white', 'border-red-500');
      btnVoice.setAttribute('aria-label', 'Start voice input');
      if(error === "not allowed"){
        // user denied microphone - give actionable instruction
        appendSystemMsg("Microphone access denied. Allow it in Chrome settings and try again.");
        announce('Microphone unavailable.', 'assertive');
      } else if (error && error !== "no-speech"){
        appendSystemMsg("Voice input error: " + error);
      }
    }
  );

  btnVoice.addEventListener('click', () => {
    if (asrIsActive()) {
      stopListening();
      btnVoice.classList.remove('active', 'bg-red-500', 'text-white', 'border-red-500');
      btnVoice.setAttribute('aria-label', 'Start voice input');
      voiceStatus.classList.add('hidden');
    } else {
      btnVoice.classList.add('active', 'bg-red-500', 'text-white', 'border-red-500');
      btnVoice.setAttribute('aria-label', 'Stop voice input');
      voiceStatus.classList.remove('hidden');
      voiceTranscript.textContent = '';
      startListening();
      announce('Microphone ready.', 'assertive');
    }
  });
}

async function sendQuestion() {
  const question = chatInput.value.trim();
  if (!question) return;

  chatInput.value = '';

  // Ensure we have page data
  if (!pageData) {
    appendMsg('user', question);
    const typing = appendTyping();
    pageData = await extractFromPage();
    typing.remove();
    if (!pageData) {
      appendMsg('assistant', "I couldn't read this page. Please refresh and try again.");
      return;
    }
  } else {
    appendMsg('user', question);
  }

  const typing = appendTyping();
  chatHistory.push({ role: 'user', content: question });
  announce('Answering your question.', 'polite');

  try {
    const { answer, sourceText, sourceXPath } = await answerQuestion(question, pageData, chatHistory);
    typing.remove();
    appendMsg('assistant', answer, sourceText, sourceXPath);

    // chatHistory.push({ role: 'assistant', content: answer });

    // testing new

    chatHistory.push({ 
      role: 'assistant', 
      content: answer, 
      sourceText: sourceText, 
      sourceXPath: sourceXPath 
    });

    if (chatHistory.length >= 20) chatHistory = chatHistory.slice(-20);
    if (_ttsEnabled){ speak(answer, { interrupt: true })}
    else {
      writeLiveRegion(answer); // for screen reader users in TTS-off mode, still announce new answers via live region updates
    };

    // Persist updated chat history for this tab
    saveTabState(currentTabId, {
      url: pageData?.url,
      pageData,
      chatHistory,
      outlineLines: _lastOutlineLines,
      gistLine: _lastGistLine
    });
  } catch (err) {
    typing.remove();
    appendMsg('assistant', 'Sorry, something went wrong answering that question.');
    announce('Could not find an answer on this page.', 'assertive');
  }
}

function appendMsg(role, text, sourceText, sourceXPath) {
  const msg = document.createElement('div');
  msg.className = role === 'user'
    ? 'flex justify-end'
    : 'flex justify-start';

  const bubble = document.createElement('div');
  bubble.className = role === 'user'
    ? 'max-w-[85%] px-3 py-2 rounded-2xl rounded-br-sm bg-violet-600 text-white text-sm leading-relaxed'
    : 'max-w-[85%] px-3 py-2 rounded-2xl rounded-bl-sm bg-[#2a2a2a] text-[#f1f5f9] text-sm leading-relaxed';
  bubble.textContent = text;

  if (sourceText && sourceXPath) {
    const src = document.createElement('div');
    src.className = 'mt-1.5 text-xs text-violet-400 cursor-pointer underline decoration-dotted hover:text-violet-600';
    src.setAttribute('role', 'button');
    src.setAttribute('tabindex', '0');
    src.setAttribute('aria-label', `Jump to source: ${sourceText}`);
    src.textContent = `↗ "${sourceText}"`;
    src.addEventListener('click', () => jumpToXPath(sourceXPath));
    src.addEventListener('keydown', e => { if (e.key === 'Enter') jumpToXPath(sourceXPath); });
    bubble.appendChild(src);
  }

  msg.appendChild(bubble);
  chatLog.appendChild(msg);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function appendTyping() {
  const msg = document.createElement('div');
  msg.className = 'flex justify-start';
  msg.innerHTML = `<div class="flex gap-1 px-3 py-2.5 bg-[#2a2a2a] rounded-2xl rounded-bl-sm" aria-label="Thinking"><div class="typing-dot"></div><div class="typing-dot"></div><div class="typing-dot"></div></div>`;
  chatLog.appendChild(msg);
  chatLog.scrollTop = chatLog.scrollHeight;
  return msg;
}

function appendSystemMsg(text) {
  const el = document.createElement('div');
  el.className = 'text-center text-xs text-slate-600 py-1';
  el.textContent = text;
  chatLog.appendChild(el);
}

function renderNavPanel(silent = false) {
  if (!pageData) return;
  document.getElementById('page-map-details')?.remove();

  const details = document.createElement('div');
  details.id = 'page-map-details';
  details.className = 'flex flex-col gap-3';
  pageMapContent.appendChild(details);

  // TTS summary
  const actionCount = (pageData.keyActionLinks || []).length;
  const formCount = (pageData.forms || []).length;
  const contactCount = pageData.contactInfo ? pageData.contactInfo.emails.length + pageData.contactInfo.phones.length : 0;
  const ieCount = (pageData.interactiveElements || []).length;
  const linkCount = (pageData.mainContentLinks || pageData.links || []).length;
 if(!silent){
   announce(
    `Page map ready. ${actionCount} key action${actionCount !== 1 ? 's' : ''}, ${formCount} form${formCount !== 1 ? 's' : ''}, ${contactCount} contact detail${contactCount !== 1 ? 's' : ''}, ${ieCount} interactive element${ieCount !== 1 ? 's' : ''}, ${linkCount} content link${linkCount !== 1 ? 's' : ''}.`,
    'assertive'
  )
 };

  function makeSection(title) {
    const el = document.createElement('div');
    el.className = 'text-xs font-semibold text-slate-400 uppercase tracking-widest mt-3 mb-1.5 first:mt-0';
    el.textContent = title;
    el.setAttribute('role', 'heading');
    el.setAttribute('aria-level', '3');
    return el;
  }

  const intro = document.createElement('div');
  intro.className = 'pt-2 border-t border-[#333333]';
  intro.innerHTML = `<div class="text-xs font-semibold text-slate-500 uppercase tracking-widest mb-2">Quick Access</div>`;
  details.appendChild(intro);

  function emptyNote(msg) {
    const el = document.createElement('p');
    el.className = 'text-xs text-slate-400 italic';
    el.textContent = msg;
    return el;
  }

  // ── Section 1: Key Actions ────────────────────────────────────────────────
  details.appendChild(makeSection('Key Actions'));
  const keyLinks = pageData.keyActionLinks || [];
  if (keyLinks.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'flex flex-wrap gap-1.5';
    keyLinks.forEach(link => {
      const chip = document.createElement('button');
      chip.className = 'text-xs px-3 py-1.5 rounded-full border border-[#333333] text-slate-400 bg-[#2a2a2a] hover:bg-violet-600 hover:text-white hover:border-violet-600 transition-colors cursor-pointer';
      chip.textContent = link.text.slice(0, 40);
      chip.setAttribute('aria-label', `Key action: ${link.text}`);
      chip.addEventListener('click', () => {
        if (link.id) {
          chrome.runtime.sendMessage({ target: 'content', type: 'ACTIVATE_ELEMENT', id: link.id, text: link.text });
          if (_ttsEnabled) speak('Opening ' + link.text);
          return;
        }
        jumpToXPath(link.xpath);
        if (_ttsEnabled) speak('Jumping to ' + link.text);
      });
      chips.appendChild(chip);
    });
    details.appendChild(chips);
  } else {
    details.appendChild(emptyNote('No key action links found on this page.'));
  }

  // ── Section 2: Forms ─────────────────────────────────────────────────────
  details.appendChild(makeSection('Forms'));
  const forms = pageData.forms || [];
  if (forms.length > 0) {
    forms.forEach(form => {
      const wrap = document.createElement('div');
      wrap.className = 'mb-2 pl-1';

      const purposeEl = document.createElement('p');
      purposeEl.className = 'text-xs font-semibold text-slate-300 mb-0.5';
      purposeEl.textContent = form.purpose;
      wrap.appendChild(purposeEl);

      if (form.fields.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'list-disc list-inside text-xs text-slate-400 space-y-0.5';
        form.fields.forEach(f => {
          const li = document.createElement('li');
          li.textContent = `${f.label || 'Unlabeled'} (${f.type})`;
          ul.appendChild(li);
        });
        wrap.appendChild(ul);
      }

      if (form.submitText) {
        const sub = document.createElement('p');
        sub.className = 'text-xs text-violet-600 mt-0.5';
        sub.textContent = `Submit: ${form.submitText}`;
        wrap.appendChild(sub);
      }

      details.appendChild(wrap);
    });
  } else {
    details.appendChild(emptyNote('No forms found on this page.'));
  }

  // ── Section 3: Contact ───────────────────────────────────────────────────
  details.appendChild(makeSection('Contact'));
  const ci = pageData.contactInfo || { emails: [], phones: [] };
  if (ci.emails.length > 0 || ci.phones.length > 0) {
    const list = document.createElement('div');
    list.className = 'flex flex-col gap-0.5';
    [...ci.emails, ...ci.phones].forEach(val => {
      const item = document.createElement('div');
      item.className = 'text-xs text-slate-300 px-1 py-0.5';
      item.textContent = val;
      list.appendChild(item);
    });
    details.appendChild(list);
  } else {
    details.appendChild(emptyNote('No contact information found on this page.'));
  }

  // ── Section 4a: Interactive Elements (grouped by landmark, tiered) ────────
  {
    const LANDMARK_ORDER = ['navigation', 'main', 'complementary', 'banner', 'contentinfo', null];
    const LANDMARK_LABELS = {
      navigation: 'Navigation',
      main: 'Main Content',
      complementary: 'Sidebar',
      banner: 'Page Header',
      contentinfo: 'Page Footer',
      null: 'Other'
    };

    function makeNavChip(item) {
      const btn = document.createElement('button');
      btn.className = 'nav-chip text-xs px-3 py-1.5 rounded-full border border-[#333333] text-slate-300 bg-[#2a2a2a] hover:bg-violet-600 hover:text-white hover:border-violet-600 transition-colors cursor-pointer';
      btn.textContent = item.text.length > 50 ? item.text.slice(0, 50) + '\u2026' : item.text;
      btn.title = item.text;
      btn.setAttribute('aria-label', item.text);
      btn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ target: 'content', type: 'ACTIVATE_ELEMENT', id: item.id, text: item.text });
        announce(`Opening ${item.text}`);
      });
      return btn;
    }

    const lmGrouped = {};
    for (const lm of LANDMARK_ORDER) lmGrouped[lm] = [];
    for (const item of (pageData.interactiveElements || [])) {
      const lm = LANDMARK_ORDER.includes(item.landmark) ? item.landmark : null;
      lmGrouped[lm].push(item);
    }

    let anyRendered = false;
    for (const lm of LANDMARK_ORDER) {
      const items = lmGrouped[lm];
      const primary = items.filter(i => i.tier === 'primary');
      const secondary = items.filter(i => i.tier !== 'primary');
      if (primary.length === 0 && secondary.length === 0) continue;
      anyRendered = true;

      const section = document.createElement('div');
      section.className = 'mb-4';

      const hdr = document.createElement('div');
      hdr.className = 'text-[10px] uppercase tracking-widest text-slate-500 mb-1.5 px-1';
      hdr.textContent = `${LANDMARK_LABELS[lm]} (${primary.length})`;
      hdr.setAttribute('role', 'heading');
      hdr.setAttribute('aria-level', '3');
      section.appendChild(hdr);

      const chipWrap = document.createElement('div');
      chipWrap.className = 'flex flex-wrap gap-1.5';
      for (const item of primary) chipWrap.appendChild(makeNavChip(item));

      if (secondary.length > 0) {
        const secondaryWrap = document.createElement('div');
        secondaryWrap.className = 'flex flex-wrap gap-1.5 mt-1';
        secondaryWrap.hidden = true;
        for (const item of secondary) secondaryWrap.appendChild(makeNavChip(item));

        const total = primary.length + secondary.length;
        const toggle = document.createElement('button');
        toggle.className = 'show-all-toggle';
        toggle.dataset.expanded = 'false';
        toggle.textContent = `Show all (${total})`;
        toggle.addEventListener('click', () => {
          const expanded = toggle.dataset.expanded === 'true';
          toggle.dataset.expanded = String(!expanded);
          toggle.textContent = expanded ? `Show all (${total})` : 'Show less';
          secondaryWrap.hidden = expanded;
        });

        chipWrap.appendChild(toggle);
        section.appendChild(chipWrap);
        section.appendChild(secondaryWrap);
      } else {
        section.appendChild(chipWrap);
      }

      details.appendChild(section);
    }

    if (!anyRendered) {
      details.appendChild(makeSection('Interactive Elements'));
      details.appendChild(emptyNote('No interactive elements found on this page.'));
    }
  }

  // ── Section 4b: Content Links ────────────────────────────────────────────
  const contentLinks = pageData.mainContentLinks || pageData.links || [];
  details.appendChild(makeSection(`Content Links (${contentLinks.length})`));
  if (contentLinks.length > 0) {
    const list = document.createElement('div');
    list.className = 'flex flex-col gap-1';
    contentLinks.slice(0, 20).forEach(link => {
      const item = document.createElement('div');
      item.className = 'flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[#2a2a2a] border border-transparent hover:border-[#333333] transition-all group';
      item.setAttribute('role', 'link');
      item.setAttribute('tabindex', '0');
      item.setAttribute('aria-label', `Navigate to link: ${link.text}`);
      item.innerHTML = `<span class="w-1.5 h-1.5 bg-violet-400 rounded-full flex-shrink-0" aria-hidden="true"></span><span class="text-sm text-slate-200 flex-1 truncate">${escHtml(link.text)}</span><span class="text-xs text-slate-600 truncate max-w-[120px]" aria-hidden="true">${escHtml((() => { try { return new URL(link.href).hostname; } catch { return link.href.slice(0, 30); } })())}</span>`;
      item.addEventListener('click', () => {
        if (isExternalLink(link.href)) {
          showLinkOptions(link.href, link.text);
        } else if (isSamePageAnchor(link.href)) {
          jumpToXPath(link.xpath);
          if (_ttsEnabled) speak('Jumping to section: ' + link.text);
        } else {
          jumpToXPath(link.xpath);
          if (_ttsEnabled) speak('Jumping to: ' + link.text);
        }
      });
      item.addEventListener('keydown', e => { if (e.key === 'Enter') item.click(); });
      list.appendChild(item);
    });
    details.appendChild(list);
  } else {
    details.appendChild(emptyNote('No content links found on this page.'));
  }

  // ── Section 5: Landmarks & Headings ──────────────────────────────────────
  details.appendChild(makeSection('Landmarks'));
  if (pageData.landmarks.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'flex flex-wrap gap-1.5';
    pageData.landmarks.forEach(lm => {
      const chip = document.createElement('button');
      chip.className = 'text-xs px-3 py-1.5 rounded-full border border-teal-900 text-teal-300 bg-teal-950 hover:bg-teal-600 hover:text-white hover:border-teal-600 transition-colors cursor-pointer';
      chip.textContent = lm.label || lm.role;
      chip.setAttribute('aria-label', `Jump to ${lm.role}: ${lm.label}`);
      chip.addEventListener('click', () => { jumpToXPath(lm.xpath); if (_ttsEnabled) speak('Jumping to ' + lm.label); });
      chips.appendChild(chip);
    });
    details.appendChild(chips);
  } else {
    details.appendChild(emptyNote('No landmarks found on this page.'));
  }

  if (pageData.headings.length > 0) {
    details.appendChild(makeSection('Headings'));
    const chips = document.createElement('div');
    chips.className = 'flex flex-wrap gap-1.5';
    pageData.headings.slice(0, 12).forEach(h => {
      const chip = document.createElement('button');
      chip.className = 'text-xs px-3 py-1.5 rounded-full border border-[#333333] text-slate-400 bg-[#2a2a2a] hover:bg-violet-600 hover:text-white hover:border-violet-600 transition-colors cursor-pointer';
      chip.textContent = `H${h.level} · ${h.text.slice(0, 30)}`;
      chip.setAttribute('aria-label', `Jump to heading: ${h.text}`);
      chip.addEventListener('click', () => { jumpToXPath(h.xpath); if (_ttsEnabled) speak('Jumping to ' + h.text); });
      chips.appendChild(chip);
    });
    details.appendChild(chips);
  }
}

// ── Shared helpers ────────────────────────────────────────────────────────────

async function extractFromPage() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({target: "content",type: "PING"},(pingResp) => {
      if(chrome.runtime.lastError || !pingResp?.ok) {
        // Content script not ready - inject it manually
        chrome.tabs.query({active: true, currentWindow: true}, (tabs) => {
          if(!tabs[0]?.id) {resolve(null); return;}
          chrome.scripting.executeScript(
            {target: {tabId: tabs[0].id}, files:["content.js"]},
            () => {
              if(chrome.runtime.lastError) {resolve(null); return;}
              // small delay to let content script initialize
              setTimeout(() => {
                chrome.runtime.sendMessage({target: "content",type: "EXTRACT_PAGE"},(resp) => {
                  if(chrome.runtime.lastError || !resp?.ok) resolve(null);
                  else resolve(resp.data);
                });
              },200);
            }
          )
        })
      } else {
        // content script ready - extract immediately
        chrome.runtime.sendMessage({target: "content",type: "EXTRACT_PAGE"},(resp) => {
          if(chrome.runtime.lastError || !resp?.ok) resolve(null);
          else resolve(resp.data);
        })
      }
    })
  })
}

function jumpToXPath(xpath) {
  chrome.runtime.sendMessage({ target: 'content', type: 'SCROLL_TO_XPATH', xpath },
    (resp) => {
      if (chrome.runtime.lastError) {
        console.error('[ScreenAgent] jumpToXPath relay error:', chrome.runtime.lastError.message, '\nxpath:', xpath);
        announce('Could not navigate to that section.', 'assertive');
        return;
      }
      console.log('[ScreenAgent] SCROLL_TO_XPATH resp:', resp, '\nxpath:', xpath);
      if (resp?.ok) announce('Navigating to section.', 'polite');
      if (!resp?.ok) {
        announce('Could not navigate to that section.', 'assertive');
      }
    }
  )
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function writeLiveRegion(text){
  chrome.runtime.sendMessage({target: 'content', type: 'WRITE_LIVE_REGION',text}).catch(() => {}); // fail silently if content script not ready
}

function isExternalLink(href) {
  try {
    const url = new URL(href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (pageData?.url) {
      const page = new URL(pageData.url);
      if (url.hostname === page.hostname && url.pathname === page.pathname) return false;
    }
    return true;
  } catch { return false; }
}

function isSamePageAnchor(href) {
  if (!pageData?.url) return false;
  try {
    const url = new URL(href);
    const page = new URL(pageData.url);
    return url.hostname === page.hostname && url.pathname === page.pathname && url.hash !== '';
  } catch { return false; }
}

function cancelLinkPreview(silent = false) {
  _previewPending = null;
  if (_previewKeyListener) { _previewKeyListener(); _previewKeyListener = null; }
  const el = document.getElementById('link-preview-options');
  if (el) el.remove();
  if (!silent && _ttsEnabled) speak('Cancelled.');
}

function showLinkOptions(href, linkText) {
  cancelLinkPreview(true);
  _previewPending = { url: href, linkText };

  // Switch to Q&A tab so buttons appear in the chat log
  const qaTab = [...tabs].find(t => t.dataset.panel === 'qa');
  qaTab?.click();

  if (_ttsEnabled) speak(`Link: ${linkText}. Press 1 for quick summary, press 2 to go there, or Escape to cancel.`);

  const wrapper = document.createElement('div');
  wrapper.id = 'link-preview-options';
  wrapper.className = 'flex justify-start';
  wrapper.innerHTML = `<div class="flex flex-col gap-2 p-3 bg-[#2a2a2a] rounded-2xl rounded-bl-sm max-w-[85%]" role="group" aria-label="Link options"><div class="text-xs text-slate-400 mb-1">Link: <span class="text-slate-200">${escHtml(linkText.slice(0, 60))}</span></div><div class="flex gap-2"><button id="btn-preview-summary" class="flex-1 text-xs px-3 py-2 rounded-lg border border-violet-600 text-violet-300 bg-violet-950 hover:bg-violet-600 hover:text-white transition-colors">1 · Quick Summary</button><button id="btn-preview-go" class="flex-1 text-xs px-3 py-2 rounded-lg border border-[#333333] text-slate-300 bg-[#1a1a1a] hover:bg-[#333333] transition-colors">2 · Go There</button></div></div>`;

  chatLog.appendChild(wrapper);
  chatLog.scrollTop = chatLog.scrollHeight;

  wrapper.querySelector('#btn-preview-summary').addEventListener('click', () => executeLinkPreview('summary'));
  wrapper.querySelector('#btn-preview-go').addEventListener('click', () => executeLinkPreview('go'));

  function keyHandler(e) {
    if (e.key === '1') executeLinkPreview('summary');
    else if (e.key === '2') executeLinkPreview('go');
    else if (e.key === 'Escape') cancelLinkPreview();
  }
  document.addEventListener('keydown', keyHandler);
  _previewKeyListener = () => document.removeEventListener('keydown', keyHandler);
}

async function executeLinkPreview(choice) {
  if (!_previewPending) return;
  const { url, linkText } = _previewPending;
  cancelLinkPreview(true);

  if (choice === 'go') {
    if (_ttsEnabled) speak('Navigating to ' + linkText);
    chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
      if (activeTabs[0]?.id) chrome.tabs.update(activeTabs[0].id, { url });
    });
    return;
  }

  // choice === 'summary'
  if (_ttsEnabled) speak('Fetching summary. Please wait.');
  const typing = appendTyping();

  chrome.runtime.sendMessage({ type: 'FETCH_PREVIEW', url }, async (resp) => {
    typing.remove();
    if (chrome.runtime.lastError || !resp?.ok || !resp.data) {
      const msg = 'Could not fetch a summary for that link.';
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      return;
    }
    const summary = await generateLinkPreview(resp.data);
    appendMsg('assistant', summary);
    if (_ttsEnabled) speak(summary, { interrupt: true });
  });
}

// ── Per-tab state persistence ─────────────────────────────────────────────────

/**
 * Save current UI state for a tab to chrome.storage.session.
 * @param {number|null} tabId
 * @param {{ pageData: object, chatHistory: object[], outlineLines: string[], gistLine: string }} data
 */
// function saveTabState(tabId, data) {
//   if (!tabId) return;
//   chrome.storage.session.set({
//     [`tab_${tabId}`]: { ...data, analyzedAt: Date.now() }
//   });

// }

function saveTabState(tabId, data) {
  if (!tabId) return;
  // Use a promise or a log to confirm it's actually saving
  chrome.storage.session.set({
    [`tab_${tabId}`]: { 
      ...data, 
      analyzedAt: Date.now() 
    }
  }, () => {
    if (chrome.runtime.lastError) {
      console.error("Save failed:", chrome.runtime.lastError);
    }
  });
}

// ── Tab state restore / clear helpers ─────────────────────────────────────────

/** Restore the outline panel by rebuilding DOM from saved data (with fresh event listeners). */
function restoreOutline(saved) {
  const gistLine = saved?.gistLine ?? '';
  const outlineLines = saved?.outlineLines ?? [];
  const headings = saved?.pageData?.headings ?? [];
  if (!gistLine && !outlineLines.length && !headings.length) return;
  _lastGistLine = gistLine;
  _lastOutlineLines = outlineLines;
  buildOutlineDOM(gistLine,outlineLines,headings);
  _lastRenderedSignature = getPageSignature(saved?.pageData ?? null);
}

/** Re-render chat bubbles from a saved history array. */
// function restoreChatHistory(history) {
//   chatLog.innerHTML = '';
//   if (!history?.length) return;
//   history.forEach(({ role, content }) => appendMsg(role, content));
// }

// testing new version 

function restoreChatHistory(history) {
  chatLog.innerHTML = ''; // Clears the previous tab's UI
  
  if (!history || history.length === 0) return;
  
history.forEach((msg) => {
    // Pass ALL properties (role, content, sourceText, sourceXPath)
    // appendMsg handles the undefined values gracefully.

    appendMsg(msg.role, msg.content, msg.sourceText, msg.sourceXPath);


  });


  
  

  


  // Ensure the view scrolls to the latest message
  chatLog.scrollTop = chatLog.scrollHeight;
}

/** Reset the outline panel to its empty state. */
function clearOutline() {
  _lastRenderedSignature = null;
  pageMapContent.innerHTML = '';
  pageMapContent.style.display = 'none';
  pageMapEmpty.style.display = '';
}

/** Clear the chat log and reset the navigate panel. */
function clearChat() {
  chatLog.innerHTML = '';
}

function clearAnalysisTimeout() {
  if (_analysisTimeout) {
    clearTimeout(_analysisTimeout);
    _analysisTimeout = null;
  }
}

function getPageSignature(data) {
  if (!data?.url) return null;
  const headingSig = (data.headings || []).slice(0, 3).map(h => h.text).join('|');
  const actionSig = (data.keyActionLinks || []).slice(0, 3).map(a => a.text).join('|');
  return `${data.url}::${headingSig}::${actionSig}`;
}

function setAnalysisMessage(text) {
  const p = pageMapEmpty?.querySelector('p');
  if (p) p.textContent = text;
}

async function handlePageUpdated(nextPageData, { fromCache = false, shouldSpeak = true, forceReplace = false } = {}) {
  if (!nextPageData) return;

  const signature = getPageSignature(nextPageData);
  if (signature && signature === _lastRenderedSignature) return;

  // Store data always, but don't render until LLM is ready
  if (getEngineStatus() !== 'ready') {
    pageData = nextPageData;
    window.currentPageData = pageData;
    return;
  }

  if (forceReplace || !pageData || fromCache || pageData.url !== nextPageData.url) {
    clearOutline();
    pageData = nextPageData;
    window.currentPageData = pageData;
    _lastRenderedSignature = signature;
    await renderOutline({ shouldSpeak });
    renderNavPanel(true);
    return;
  }

  _pendingPageData = nextPageData;
  showStaleBanner(() => {
    pageData = _pendingPageData;
    _pendingPageData = null;
    window.currentPageData = pageData;
    _lastRenderedSignature = getPageSignature(pageData);
    renderOutline({ shouldSpeak });
    renderNavPanel(true);
    announce('Page refreshed.');
  });
}

function requestCurrentPageAnalysis({ silent = false } = {}) {
  clearAnalysisTimeout();
  if (!silent) setAnalysisMessage('Analyzing the current page…');

  _analysisTimeout = setTimeout(async () => {
    _analysisTimeout = null;
    const extracted = await extractFromPage();
    if (extracted) {
      handlePageUpdated(extracted, { shouldSpeak: true, forceReplace: true });
      return;
    }
    setAnalysisMessage('Could not read this page. Try refreshing and reopening the panel.');
  }, ANALYSIS_TIMEOUT_MS);

  chrome.runtime.sendMessage({ type: 'REQUEST_CURRENT_PAGE' }, async (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp?.tabId) currentTabId = resp.tabId;
    if (resp?.pageData) {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!activeTab || resp.pageData.url !== activeTab.url) return; // URL mismatch — let timeout do fresh extraction
      clearAnalysisTimeout();
      await handlePageUpdated(resp.pageData, { fromCache: !!resp.fromCache, shouldSpeak: true, forceReplace: true });
    } else if (resp?.ok === false) {
      clearAnalysisTimeout();
      setAnalysisMessage('Could not read this page. Try refreshing and reopening the panel.');
    }
  });
}
