// sidepanel.js — main controller for the Screen Agent Side Panel UI
// Primary (and only) UI surface. Handles per-tab state persistence and tab-switch awareness.
// State is saved to chrome.storage.session after every analysis and Q&A turn.

import { initEngine, generateOutline, answerQuestion, getEngineStatus, generateLinkPreview, routeUtterance } from '../agent/llm.js';
import { speak, stop as ttsStop, pause as ttsPause, resume as ttsResume, isPaused, isSpeaking, loadPrefs, setRate, announce } from '../core/tts.js';
import { init as asrInit, startListening, stopListening, isActive as asrIsActive, requestMicPermission } from '../core/asr.js';

const QUESTION_SHAPE = /^\s*(what|where|which|how|why|when|who|whose|is|are|was|were|do|does|did|can|could|should|would|will|may|might)\b/i;
const INFORMATIONAL_PHRASES = ['tell me', 'let me know', 'any idea', 'do i need', 'is there', 'are there'];
const DESTRUCTIVE_LABELS = ['cancel', 'close', 'delete', 'back', 'dismiss', 'discard', 'remove', 'sign out', 'log out', 'logout', 'sign-out'];

const ACTION_OVERRIDE =
  /\b(open|click|tap|press|go to|navigate|activate|enable|disable|toggle|submit|close|delete|search|find|look up|look for|type|enter|fill( in| out)?|write|select|choose|pick|check|uncheck|tick|untick|agree|continue|next|back|previous|confirm|cancel|clear|scroll)\b/i;

function isQuestionShapedUtterance(utterance) {
  if (ACTION_OVERRIDE.test(utterance)) return false;
  if (QUESTION_SHAPE.test(utterance)) return true;
  const lower = utterance.toLowerCase();
  return INFORMATIONAL_PHRASES.some((phrase) => lower.includes(phrase));
}

// safeAnnounce: silenced when SR mode is active (_ttsEnabled = false).
// Screen readers handle their own narration; our system announcements
// become double-speech noise in that mode.
// Exception: the two SR-mode toggle confirmations call safeAnnounce() directly
// so the user always hears that the mode changed.
function safeAnnounce(msg, priority) {
  if (_tabSwitching) return;
  if (!_ttsEnabled) return;
  if (_answerRecentlySpoken) return;
  announce(msg, priority);
}

// announceToSR: writes text into a live region inside the side panel DOM so
// the screen reader picks it up regardless of page context.
// Used in SR mode wherever speak() is silenced.
function announceToSR(text) {
  if (_tabSwitching) return;
  if (!text) return;
  let region = document.getElementById('sa-panel-live');
  if (!region) {
    region = document.createElement('div');
    region.id = 'sa-panel-live';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'assertive');
    region.setAttribute('aria-atomic', 'true');
    region.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;padding:0;margin:0;';
    document.body.appendChild(region);
  }
  // Clear first so identical consecutive answers still get announced
  region.textContent = '';
  setTimeout(() => { region.textContent = text; }, 50);
}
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
const btnMicHeader    = $('btn-mic-header');

// ── State ─────────────────────────────────────────────────────────────────────
let pageData    = null;
let chatHistory = [];
let currentTabId = null;
let _previewPending = null;
let _previewKeyListener = null;
let _pendingPageData = null;
let _analysisTimeout = null;
let _lastRenderedSignature = null;
let _lastOutlineLines = [];
let _lastGistLine = '';

let _ttsEnabled = true;
let _outlineFromLLM = false;
let _answerRecentlySpoken = false; // guard: don't overwrite live region with gist if answer just read
let _tabSwitching = false; // guard: silence SR announcements for 1.5 s after tab switch
let _micAvailable = true;
let _srMode = false;

const ANALYSIS_TIMEOUT_MS = 8000;



function setupTTSControls() {

  const btnPause   = document.getElementById('btn-tts-pause');
  const iconPause  = document.getElementById('icon-pause');
  const iconResume = document.getElementById('icon-resume');
  const speedSlider = document.getElementById('tts-speed');
  const speedLabel  = document.getElementById('tts-speed-label');
  const btnSRMode  = document.getElementById('btn-sr-mode');
  let _rateDebounce = null;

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
    safeAnnounce('Stopped.', 'assertive');
  });

 btnPause.addEventListener('click', () => {
  if (!isPaused() && !isSpeaking()) {
    syncPauseBtn();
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

    clearTimeout(_rateDebounce);
    _rateDebounce  = setTimeout(() => {
      setRate(val);
      chrome.storage.local.set({ tts_rate: val });
    }, 300);

  });

  if (btnSRMode) {
    btnSRMode.addEventListener('click', () => {
      _ttsEnabled = !_ttsEnabled;
      chrome.storage.local.set({ srMode: !_ttsEnabled });

      if (!_ttsEnabled) {
        ttsStop();
        syncPauseBtn();
        btnSRMode.blur();
        for (const child of $('panel-content').children) {
          // Exclude: main-header (keeps SR button reachable), input-bar (chat input + send/voice always interactive)
          // Note: panel-qa is now inside main-scroll, not a direct child, so main-scroll gets inert.
          // Screen reader reading cursor still works through inert; only Tab navigation is blocked.
          if (child.id !== 'main-header' && child.id !== 'input-bar') child.setAttribute('inert', '');
        }
        btnSRMode.classList.add('bg-violet-600', 'text-white', 'border-violet-600');
        btnSRMode.classList.remove('text-slate-400', 'hover:bg-violet-950', 'hover:text-violet-400');
        btnSRMode.setAttribute('aria-label', 'Enable Screen Agent voice');
        setTimeout(() => announce('Screen reader mode on. Screen Agent voice disabled.', 'assertive'), 50);
      } else {
        syncPauseBtn();
        for (const child of $('panel-content').children) {
          child.removeAttribute('inert');
        }
        btnSRMode.classList.remove('bg-violet-600', 'text-white', 'border-violet-600');
        btnSRMode.classList.add('text-slate-400', 'hover:bg-violet-950', 'hover:text-violet-400');
        btnSRMode.setAttribute('aria-label', 'Enable screen reader mode');
        announce('Screen Agent voice enabled.', 'assertive');

        const gist = pageData?.gist || pageData?.title;
        if (gist) setTimeout(() => speak(gist), 2000);
      }
    });

    btnSRMode.setAttribute('aria-label', 'Enable screen reader mode');
  }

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
  banner.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.375rem 0.75rem;font-size:0.75rem;color:var(--text2);background:var(--bg3);border-bottom:1px solid var(--border);flex-shrink:0;';
  banner.innerHTML = `
    <span style="color:var(--text)">Page content has changed. Refresh to update.</span>
    <div style="display:flex;align-items:center;gap:0.25rem;">
      <button id="stale-refresh-btn" style="padding:0.2rem 0.5rem;border-radius:0.25rem;background:var(--send-btn);color:var(--send-btn-text);font-size:0.7rem;border:none;cursor:pointer;font-family:'IBM Plex Mono',monospace;" aria-label="Refresh page analysis">Refresh</button>
      <button id="stale-dismiss-btn" style="padding:0.2rem 0.4rem;border-radius:0.25rem;background:transparent;color:var(--text2);font-size:0.8rem;border:none;cursor:pointer;" aria-label="Dismiss">✕</button>
    </div>
  `;

  const mainScroll = $('main-scroll');
  if (mainScroll) mainScroll.insertBefore(banner, mainScroll.firstChild);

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

  const isMac = navigator.platform.toUpperCase().includes('MAC');

  skipBtn.addEventListener('click', () => {
    chrome.storage.local.set({ micGranted: false });
    setupGoToStep(2);
  }, { once: true });

  async function requestMic() {
    const { granted, error } = await requestMicPermission();

    if (granted) {
      chrome.storage.local.set({ micGranted: true });
      statusEl.textContent = 'Microphone access granted.';
      setupSpeak('Microphone access granted. Moving on.');
      setTimeout(() => setupGoToStep(2), 1800);
      return;
    }

    chrome.storage.local.set({ micGranted: false });

    let msg = 'Microphone access denied.';
    if (error === 'NotAllowedError') {
      if (isMac) {
        msg += ' On macOS go to System Settings → Privacy & Security → Microphone and make sure Chrome is toggled on. Then click Retry.';
      } else {
        msg += ' On Windows go to Settings → Privacy & Security → Microphone and make sure Chrome or Edge is toggled on. Then click Retry.';
      }
      msg += ' You may also need to allow microphone at chrome://settings/content/microphone';
    }

    statusEl.textContent = msg;
    setupSpeak('Microphone access was denied. Press Retry microphone to try again, or Continue without microphone to skip.');
    retryBtn.hidden = false;
    setTimeout(() => retryBtn.focus(), 50);
    retryBtn.addEventListener('click', () => {
      retryBtn.hidden = true;
      statusEl.textContent = '';
      requestMic();
    }, { once: true });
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

// ── Settings panel ────────────────────────────────────────────────────────────
function initSettingsPanel() {
  const btnSettings      = $('btn-settings');
  const btnSettingsBack  = $('btn-settings-back');
  const panelContent     = $('panel-content');
  const settingsPanel    = $('settings-panel');
  const btnSettingsMic   = $('btn-settings-mic');
  const themeRadios      = document.querySelectorAll('input[name="settings-theme"]');
  const btnSettingsSR    = $('btn-settings-sr');
  const settingsRateSlider = $('settings-tts-rate');
  const settingsRateLabel  = $('settings-rate-label');

  function syncSRButton() {
    const isOn = !_ttsEnabled;
    btnSettingsSR.setAttribute('aria-pressed', String(isOn));
    btnSettingsSR.textContent = isOn ? 'On' : 'Off';
  }

  // Open settings
  btnSettings.addEventListener('click', () => {
    panelContent.hidden = true;
    settingsPanel.hidden = false;
    // Sync SR toggle
    syncSRButton();
    // Sync rate slider from main slider
    const mainSlider = $('tts-speed');
    if (mainSlider) {
      settingsRateSlider.value = mainSlider.value;
      settingsRateLabel.textContent = parseFloat(mainSlider.value).toFixed(1) + '×';
    }
    // Sync theme radios from storage
    chrome.storage.local.get('theme', ({ theme }) => {
      const t = theme || 'dark';
      themeRadios.forEach(r => { r.checked = r.value === t; });
    });
    btnSettingsBack.focus();
  });

  // Back to normal panel
  btnSettingsBack.addEventListener('click', () => {
    settingsPanel.hidden = true;
    panelContent.hidden = false;
    btnSettings.focus();
  });

  const btnGrantMic = document.getElementById('btn-settings-mic');
  btnGrantMic.addEventListener('click', async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(t => t.stop());
      chrome.storage.local.set({ micGranted: true });
      btnGrantMic.textContent = 'Access granted';
      btnGrantMic.disabled = true;
    } catch (err) {
      chrome.storage.local.set({ micGranted: false });
      if (err.name === 'NotAllowedError') {
        alert('Microphone blocked. On Windows go to Settings → Privacy & Security → Microphone and enable Chrome or Edge. Then try again.');
      }
    }
  });

  // Theme toggle
  themeRadios.forEach(radio => {
    radio.addEventListener('change', () => {
      const t = radio.value;
      if (t === 'light') {
        document.documentElement.setAttribute('data-theme', 'light');
      } else {
        document.documentElement.removeAttribute('data-theme');
      }
      chrome.storage.local.set({ theme: t });
    });
  });

  // SR Mode toggle — delegates to btn-sr-mode so all existing logic runs unchanged
  btnSettingsSR.addEventListener('click', () => {
    $('btn-sr-mode').click();
    syncSRButton();
  });

  // Voice Rate slider — stays in sync with the main tts-speed slider
  let _settingsRateDebounce = null;
  settingsRateSlider.addEventListener('input', () => {
    const val = parseFloat(settingsRateSlider.value);
    settingsRateLabel.textContent = val.toFixed(1) + '×';
    const mainSlider = $('tts-speed');
    const mainLabel  = $('tts-speed-label');
    if (mainSlider) mainSlider.value = val;
    if (mainLabel)  mainLabel.textContent = val.toFixed(1) + '×';
    clearTimeout(_settingsRateDebounce);
    _settingsRateDebounce = setTimeout(() => {
      setRate(val);
      chrome.storage.local.set({ tts_rate: val });
    }, 300);
  });
}

// ── Normal panel init ─────────────────────────────────────────────────────────
function initNormalPanel() {
  $('normal-panel').hidden = false;
  setupTabs();
  setupTTSControls();
  initSettingsPanel();
  setupChatPanel();
  startModelLoad();

  // Default to showing the input bar only when Q&A is active.
  // (HTML defaults to Page Map active.)
  const inputBar = document.getElementById('input-bar');
  const qaTabActive = document.querySelector('.tab.active')?.dataset?.panel === 'qa';
  if (inputBar) inputBar.style.display = qaTabActive ? '' : 'none';

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    currentTabId = tabs[0]?.id ?? null;
  });

  requestCurrentPageAnalysis();
  checkMicAvailability();
}

async function checkMicAvailability() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(t => t.stop());
    // mic works, nothing to do
  } catch (err) {
    // mic unavailable — switch to keyboard-only mode silently
    _micAvailable = false;
    // hide the mic/voice button so user isn't confused
    if (btnVoice) btnVoice.hidden = true;
    if (btnMicHeader) btnMicHeader.hidden = true;
    // if SR mode is on, announce the fallback
    if (_srMode) {
      setTimeout(() => {
        announceToSR('Microphone unavailable on this device. Type your questions and press Enter. Press Alt Shift Q to focus the input.');
      }, 2000);
    }
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────────
(async () => {
  await loadPrefs();

  // Apply saved theme before any UI renders
  chrome.storage.local.get('theme', ({ theme }) => {
    if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light');
  });

  // Always register the message listener (needed whether in setup or normal mode)
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'PAGE_UPDATED' && msg.pageData) {
      console.log('[Stale-Debug] PAGE_UPDATED received', { reason: msg.reason, fromCache: msg.fromCache, url: msg.pageData?.url });
      clearAnalysisTimeout();
      handlePageUpdated(msg.pageData, {
        fromCache: !!msg.fromCache,
        shouldSpeak: !msg.fromCache,
        // content_updated = background.js Tier-2 silent re-analysis triggered
        // after async components (e.g. d2l-my-courses) finished rendering their
        // shadow DOM.  Treat as authoritative: replace the panel directly
        // without showing the stale banner.
        forceReplace: msg.reason === 'content_updated',
      });
      return;
    }

    if (msg.type === 'PAGE_STALE') {
      console.log('[Stale-Debug] PAGE_STALE received from background', { reason: msg.reason, hasPageData: !!pageData });
      if (pageData) {
        showStaleBanner(() => {
          requestCurrentPageAnalysis({ silent: true });
        });
        // SR mode: keep the visual stale banner but avoid speech.
        if (_ttsEnabled === false) return;
      }
      return;
    }

    if (msg.type === 'ANALYSIS_FAILED') {
      clearAnalysisTimeout();
      if (pageMapEmpty) {
        const p = pageMapEmpty.querySelector('p');
        if (p) p.textContent = 'Could not read this page. Try refreshing and reopening the panel.';
      }
      return;
    }

    if(msg.type === 'ACTIVATE_VOICE') {
      btnVoice.click();
      return;
    }

   

    if (msg.type === 'open-qna') {
      const qaTab = document.querySelector('[data-panel="qa"]');
      qaTab?.click();
      setTimeout(() => {
        const input = document.getElementById('chat-input');
        input?.focus({ preventScroll: false });
      }, 200);
      return;
    }


    if (msg.type === 'toggle-sr-mode') {
  document.getElementById('btn-sr-mode')?.click();
  return;
}

    if (msg.type !== 'TAB_SWITCHED') return;

    if (asrIsActive()) {
      stopListening();
      btnVoice.classList.remove('active', 'bg-red-500', 'text-white', 'border-red-500');
      btnVoice.setAttribute('aria-label', 'Start voice input');
      voiceStatus.classList.add('hidden');
    }

if (msg.type === 'TAB_SWITCHED') {
  _tabSwitching = true;
  setTimeout(() => { _tabSwitching = false; }, 1500);
  currentTabId = msg.tabId;

  chrome.storage.session.get(`tab_${msg.tabId}`, (result) => {
    const saved = result[`tab_${msg.tabId}`];

    if (saved?.pageData || saved?.chatHistory?.length) {
      pageData    = saved.pageData    ?? null;
      chatHistory = saved.chatHistory ?? [];
      restoreOutline(saved);
      restoreChatHistory(saved.chatHistory);
      renderNavPanel(true);
      if (_ttsEnabled && !_answerRecentlySpoken) speak('Welcome back. This page was analyzed earlier.');
      // Always sync once from the live tab so manual interactions made while the
      // panel was closed don't leave us showing stale session snapshots.
      requestCurrentPageAnalysis({ silent: true, shouldSpeak: false });
    } else {
      chatHistory = [];
      _lastGistLine = '';
      _lastOutlineLines = [];
      clearOutline();
      clearChat();
      _lastRenderedSignature = null;
      pageData = null;
      safeAnnounce('New page detected.', 'polite');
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

      const panelId = tab.getAttribute('aria-controls');
      document.querySelectorAll('.panel').forEach(p => {
        p.classList.remove('active');
      });
      const activePanel = panelId ? document.getElementById(panelId) : null;
      if (activePanel) activePanel.classList.add('active');

      // The input bar is only relevant for the Q&A panel.
      const inputBar = document.getElementById('input-bar');
      const isQA = tab.dataset.panel === 'qa';
      if (inputBar) inputBar.style.display = isQA ? '' : 'none';
    });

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

function buildOutlineDOM(gistLine, outlineLines, headings) {
  pageMapContent.innerHTML = '';

  const hasHeadings = (headings || []).length > 0;
  const hasOutline = (outlineLines || []).length > 0;
  const hasGist = !!(gistLine && gistLine.trim());

  // If we have nothing meaningful to show, keep the idle/analyzing state visible.
  if (!hasGist && !hasOutline && !hasHeadings) {
    pageMapContent.style.display = 'none';
    pageMapEmpty.style.display = '';
    const p = pageMapEmpty?.querySelector('p');
    if (p) p.textContent = 'Page map unavailable. Ask in Q&A to navigate or summarize this page.';
    return;
  }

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

  // UX choice: while the local model is still loading, don't render the
  // heuristic outline (it looks "final" and then shifts). Keep the page-map
  // in a clear loading state until the model is ready (or confirmed unavailable).
  const status = getEngineStatus();
  if (status === 'idle' || status === 'loading') {
    pageMapContent.innerHTML = '';
    pageMapContent.style.display = 'none';
    pageMapEmpty.style.display = '';
    setAnalysisMessage('Loading local model…');
    return;
  }

  let raw = '';
  try {
    raw = await generateOutline(pageData);
  } catch {
    raw = '';
  }
  _outlineFromLLM = getEngineStatus() === 'ready';
  const lines = String(raw || '').split('\n');
  let gistLine = '';
  const outlineLines = [];

  for (const line of lines) {
    if (line.startsWith('GIST:')) gistLine = line.replace('GIST:', '').trim();
    else if (line.trim().startsWith('-')) outlineLines.push(line);
  }

  // Resilience: if the model returns an unexpected format, keep a usable map.
  if (!gistLine) {
    gistLine = (pageData.gistText || pageData.title || '').toString().trim().slice(0, 240);
  }
  pageData.gist = gistLine;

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

  if (shouldSpeak && !_answerRecentlySpoken) {
    if (_ttsEnabled) speak(gistLine || pageData?.title || 'Page ready.', { interrupt: true });
    else announceToSR(gistLine || pageData?.title || 'Page ready.');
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
      if (error === 'NotAllowedError') {
        appendSystemMsg('Microphone access denied. If you already clicked Allow, check Windows Settings → Privacy & Security → Microphone and make sure Chrome or Edge is toggled on. Then try again.');
        safeAnnounce('Microphone unavailable.', 'assertive');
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
      safeAnnounce('Microphone ready.', 'assertive');
    }
  });
}

async function sendQuestion() {
  console.log('[Router] sendQuestion called');
  const question = chatInput.value.trim();
  if (!question) return;

  chatInput.value = '';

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


  const primary = (pageData.interactiveElements || [])
    .filter(e => e.tier === 'primary')
    .slice(0, 40)
    .map(e => ({ id: e.id, label: e.text, role: e.role }));

  console.log('[Router] sending elements:', primary.map(e => e.label));

  const questionShaped = isQuestionShapedUtterance(question);
  if (questionShaped) {
    console.log('[Safety] Question-shape detected, forcing answer path:', question);
  }

  // Navigation intent detection — jump directly before LLM router when not question-shaped
  const NAV_PATTERNS = /^(go to|navigate to|take me to|jump to|find|open|click|show me)\s+(.+)/i;
  const navMatch = !questionShaped ? question.match(NAV_PATTERNS) : null;

  if (navMatch) {
    const target = navMatch[2].toLowerCase().trim().replace(/\s+(section|page|tab|area|panel|menu)\s*$/i, '');

    // Search headings first
    const heading = (pageData.headings || []).find(h =>
      h.text.toLowerCase().includes(target)
    );
    if (heading) {
      jumpToXPath(heading.xpath);
      const navMsg = `Jumping to "${heading.text}"`;
      appendMsg('assistant', navMsg);
      if (_ttsEnabled) speak(`Jumping to ${heading.text}`, { interrupt: true });
      else announceToSR(`Jumping to ${heading.text}`);

      const typing = appendTyping();
      chatHistory.push({ role: 'user', content: question });
      try {
        const sectionQ = `What is in the ${heading.text} section?`;
        const { answer, sourceText, sourceXPath } = await answerQuestion(sectionQ, pageData, []);
        typing.remove();
        appendMsg('assistant', answer, sourceText, sourceXPath);
        chatHistory.push({ role: 'assistant', content: `${navMsg}\n\n${answer}` });
        if (_ttsEnabled) {
          _answerRecentlySpoken = true;
          speak(answer, { interrupt: true });
          setTimeout(() => { _answerRecentlySpoken = false; }, 8000);
        } else {
          _answerRecentlySpoken = true;
          announceToSR(answer);
          setTimeout(() => { _answerRecentlySpoken = false; }, 8000);
        }
      } catch {
        typing.remove();
        chatHistory.push({ role: 'assistant', content: navMsg });
      }
      saveTabState(currentTabId, {
        url: pageData?.url,
        pageData,
        chatHistory,
        outlineLines: _lastOutlineLines,
        gistLine: _lastGistLine,
      });
      return;
    }

    // Search interactive elements
    const element = (pageData.interactiveElements || []).find(el =>
      el.text.toLowerCase().includes(target)
    );
    if (element) {
      if (!activateElementViaContent(element.id, element.text, 'nav_pattern', question)) {
        // destructive-label gate blocked activation; fall through to answerQuestion
      } else {
        appendMsg('assistant', `Opening "${element.text}"`);
        if (_ttsEnabled) speak(`Opening ${element.text}`);
        else announceToSR(`Opening ${element.text}`);
        return;
      }
    }

    // Search content links
    const link = (pageData.mainContentLinks || []).find(l =>
      l.text.toLowerCase().includes(target)
    );
    if (link) {
      jumpToXPath(link.xpath);
      appendMsg('assistant', `Jumping to "${link.text}"`);
      if (_ttsEnabled) speak(`Jumping to ${link.text}`);
      else announceToSR(`Jumping to ${link.text}`);
      return;
    }

    // Nothing found — fall through to LLM
  }

  const routed = await routeUtterance(question, primary, chatHistory);

  console.log('[Router] result:', routed);

  if (!questionShaped && routed.tool === 'activate_element') {
    const element = (pageData.interactiveElements || []).find(e => e.id === routed.args.id);
    if (element) {
      if (!activateElementViaContent(element.id, element.text, 'tool_calling', question)) {
        // destructive-label gate blocked activation; fall through to answerQuestion
      } else {
        appendMsg('assistant', `Activated “${element.text}”.`);
        if (_ttsEnabled) speak(`Activating ${element.text}`);
        else announceToSR(`Activating ${element.text}`);
        chatHistory.push({ role: 'user', content: question });
        chatHistory.push({ role: 'assistant', content: `Activated "${element.text}".` });
        saveTabState(currentTabId, {
          url: pageData?.url,
          pageData,
          chatHistory,
          outlineLines: _lastOutlineLines,
          gistLine: _lastGistLine,
        });
        return;
      }
    }
    // id hallucinated = fall thru to keyword dispatch
  }

  if (!questionShaped && routed.tool === 'search_and_submit') {
    const inputEl = (pageData.interactiveElements || []).find(e => e.id === routed.args.input_id);
    const inputLabel = inputEl?.text || routed.args.input_id;
    const query = routed.args.query;
    const submit_id = routed.args.submit_id;

    chatHistory.push({ role: 'user', content: question });

    const resp = await searchAndSubmitViaContent(routed.args.input_id, query, submit_id);

    if (resp.success) {
      const msg = `Searching for "${query}".`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      saveTabState(currentTabId, {
        url: pageData?.url,
        pageData,
        chatHistory,
        outlineLines: _lastOutlineLines,
        gistLine: _lastGistLine,
      });
      return;
    }

    if (resp.reason === 'not_found') {
      const msg = `I couldn't find a search box on this page.`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      return;
    }

    if (resp.reason === 'not_a_text_field') {
      const msg = `I found a search box but couldn't type into it.`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      return;
    }

    if (resp.reason === 'value_mismatch') {
      const actual = resp.finalValue ?? '';
      const msg = `I typed "${actual}" into the search box but it may have been modified.`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      return;
    }

    if (resp.reason === 'no_submit_mechanism') {
      const msg = `I filled the search box with "${query}" but couldn't submit it. Try pressing Enter.`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      return;
    }

    // relay_error / no_response — fall through to answerQuestion
  }

  if (!questionShaped && routed.tool === 'fill_field') {
    const element = (pageData.interactiveElements || []).find(e => e.id === routed.args.id);
    const label = element?.text || routed.args.id;
    const value = routed.args.value;

    chatHistory.push({ role: 'user', content: question });

    const resp = await fillFieldViaContent(routed.args.id, value);

    if (resp.success) {
      const msg = `Filled "${label}" with "${value}".`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      saveTabState(currentTabId, {
        url: pageData?.url,
        pageData,
        chatHistory,
        outlineLines: _lastOutlineLines,
        gistLine: _lastGistLine,
      });
      return;
    }

    if (resp.reason === 'not_a_text_field') {
      const msg = `That element is not a text field and cannot be filled.`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      return;
    }

    if (resp.reason === 'value_mismatch') {
      const actual = resp.finalValue ?? '';
      const msg = actual
        ? `The field accepted "${actual}" — it may have been truncated or reformatted.`
        : `The field did not accept the value. It may have a format restriction.`;
      appendMsg('assistant', msg);
      if (_ttsEnabled) speak(msg);
      else announceToSR(msg);
      chatHistory.push({ role: 'assistant', content: msg });
      return;
    }

    // not_found / relay_error / no_response — fall through to answerQuestion
  }

  // describe_page → falls through to answerQuestion below

  if (routed.tool === 'describe_page') {
    const query = routed.args?.query || question;
    const typing = appendTyping();
    chatHistory.push({ role: 'user', content: query });
    safeAnnounce('Answering your question.', 'polite');
    try {
      const { answer, sourceText, sourceXPath } = await answerQuestion(query, pageData, chatHistory);
      typing.remove();
      appendMsg('assistant', answer, sourceText, sourceXPath);
      chatHistory.push({ role: 'assistant', content: answer, sourceText, sourceXPath });
      if (chatHistory.length >= 20) chatHistory = chatHistory.slice(-20);
      if (_ttsEnabled) {
        _answerRecentlySpoken = true;
        speak(answer, { interrupt: true });
        setTimeout(() => { _answerRecentlySpoken = false; }, 8000);
      } else {
        _answerRecentlySpoken = true;
        announceToSR(answer);
        setTimeout(() => { _answerRecentlySpoken = false; }, 8000);
      }
      saveTabState(currentTabId, { url: pageData?.url, pageData, chatHistory, outlineLines: _lastOutlineLines, gistLine: _lastGistLine });
    } catch (err) {
      typing.remove();
      appendMsg('assistant', 'Sorry, something went wrong answering that question.');
      safeAnnounce('Could not find an answer on this page.', 'assertive');
    }
    return;
  }

  const typing = appendTyping();
  chatHistory.push({ role: 'user', content: question });
  safeAnnounce('Answering your question.', 'polite');

  try {
    const { answer, sourceText, sourceXPath } = await answerQuestion(question, pageData, chatHistory);
    typing.remove();
    appendMsg('assistant', answer, sourceText, sourceXPath);

    chatHistory.push({ 
      role: 'assistant', 
      content: answer, 
      sourceText: sourceText, 
      sourceXPath: sourceXPath 
    });

    if (chatHistory.length >= 20) chatHistory = chatHistory.slice(-20);
    if (_ttsEnabled) {
      _answerRecentlySpoken = true;
      speak(answer, { interrupt: true });
      setTimeout(() => { _answerRecentlySpoken = false; }, 8000);
    } else {
      _answerRecentlySpoken = true;
      announceToSR(answer);
      setTimeout(() => { _answerRecentlySpoken = false; }, 8000);
    }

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
    safeAnnounce('Could not find an answer on this page.', 'assertive');
  }
}

function appendMsg(role, text, sourceText, sourceXPath, { live = true } = {}) {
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

  // SR mode: move focus to the answer bubble so JAWS/NVDA/VoiceOver
  // announce it natively through their own reading engine.
  // Only for live messages — not history restores, which would cause rapid
  // focus thrashing across all past bubbles on every tab switch.
  if (role === 'assistant' && !_ttsEnabled && live) {
    bubble.setAttribute('tabindex', '-1');
    setTimeout(() => bubble.focus(), 100);
  }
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

  const actionCount = (pageData.keyActionLinks || []).length;
  const formCount = (pageData.forms || []).length;
  const contactCount = pageData.contactInfo ? pageData.contactInfo.emails.length + pageData.contactInfo.phones.length : 0;
  const ieCount = (pageData.interactiveElements || []).length;
  const linkCount = (pageData.mainContentLinks || pageData.links || []).length;
 if(!silent){
   safeAnnounce(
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

  const navSections = pageData.navSections || [];
  if (navSections.length > 0) {
    navSections.forEach(section => {
      const items = section.items || [];
      if (items.length === 0) return;
      details.appendChild(makeSection(`${section.label} (${items.length})`));
      const chips = document.createElement('div');
      chips.className = 'flex flex-wrap gap-1.5';
      items.forEach(item => {
        const chip = document.createElement('button');
        chip.className = 'text-xs px-3 py-1.5 rounded-full border border-[#333333] text-slate-300 bg-[#2a2a2a] hover:bg-violet-600 hover:text-white hover:border-violet-600 transition-colors cursor-pointer';
        const label = item.text.slice(0, 50);
        chip.textContent = label;
        chip.setAttribute('aria-label', `Open ${item.text}`);
        chip.addEventListener('click', () => openNavSectionItem(item));
        chips.appendChild(chip);
      });
      details.appendChild(chips);
    });
  }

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
          activateElementViaContent(link.id, link.text, 'page_map_key_action');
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
      const showParenState = item.state && !item.themeSuppressStateBadge;
      const label = showParenState ? `${item.text} (${item.state})` : item.text;
      btn.textContent = label.length > 50 ? label.slice(0, 50) + '\u2026' : label;
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.addEventListener('click', () => {
        activateElementViaContent(item.id, item.text, 'page_map_interactive');
        safeAnnounce(`Opening ${item.text}`);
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
        if (link.id) {
          activateElementViaContent(link.id, link.text, 'page_map_content_link');
          if (_ttsEnabled) speak('Opening ' + link.text);
          return;
        }
        if (link.href && !isSamePageAnchor(link.href)) {
          if (isExternalLink(link.href)) {
            showLinkOptions(link.href, link.text);
          } else {
            chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
              if (tabs[0]?.id) chrome.tabs.update(tabs[0].id, { url: link.href });
            });
            if (_ttsEnabled) speak('Opening ' + link.text);
          }
          return;
        }
        if (link.xpath) {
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

/** Brief delay before reading ARIA pressed/checked — many sites flip state on the next frame. */
const ACTIVATION_TOGGLE_PATCH_DELAY_MS = 450;

/** In-page clicks should not rerun full extraction; only merge toggle state into the tapped item. */
function patchActivatedElementToggleState(id, text) {
  chrome.runtime.sendMessage(
    { target: 'content', type: 'QUERY_TOGGLE_STATE', id, text },
    (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) return;
      if (!pageData?.interactiveElements) return;
      const idx = pageData.interactiveElements.findIndex(e => e.id === id);
      if (idx === -1) return;
      const next = resp.state ?? null;
      const prev = pageData.interactiveElements[idx].state ?? null;
      if (prev === next) return;
      pageData.interactiveElements[idx] = { ...pageData.interactiveElements[idx], state: next };
      renderNavPanel(true);
      saveTabState(currentTabId, {
        url: pageData?.url,
        pageData,
        chatHistory,
        outlineLines: _lastOutlineLines,
        gistLine: _lastGistLine,
      });
    }
  );
}

function labelHasDestructiveWord(label) {
  const text = (label || '').toLowerCase();
  const tokens = text.split(/[\s\-_/.,()!?]+/).filter(Boolean);
  for (const d of DESTRUCTIVE_LABELS) {
    if (d.includes(' ')) {
      if (text.includes(d)) return d;
    } else {
      if (tokens.includes(d)) return d;
    }
  }
  return null;
}

function utteranceNamesWord(utterance, word) {
  const text = (utterance || '').toLowerCase();
  if (word.includes(' ')) return text.includes(word);
  const tokens = text.split(/[\s\-_/.,()!?]+/).filter(Boolean);
  return tokens.includes(word);
}

/**
 * Side panel DevTools console: shows what we asked the tab to activate.
 * The actual click runs in content.js — open DevTools on the **web page tab** for `[Screen Agent] ...` logs there too.
 */
function openNavSectionItem(item) {
  if (item.href && !item.href.startsWith('#') && !item.href.startsWith('javascript:')) {
    try {
      const target = new URL(item.href, pageData?.url || window.location.href);
      if (isExternalLink(target.href)) {
        showLinkOptions(target.href, item.text);
        return;
      }
      chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        if (tabs[0]?.id) chrome.tabs.update(tabs[0].id, { url: target.href });
      });
      safeAnnounce(`Opening ${item.text}`, 'assertive');
      return;
    } catch { /* fall through */ }
  }
  if (item.xpath) {
    jumpToXPath(item.xpath);
    safeAnnounce(`Jumping to ${item.text}`, 'assertive');
    return;
  }
  safeAnnounce(`Could not open ${item.text}.`, 'assertive');
}

function activateElementViaContent(id, text, reason = 'ui', utterance = null) {
  if (utterance != null && !reason.startsWith('page_map_')) {
    const matched = labelHasDestructiveWord(text);
    if (matched && !utteranceNamesWord(utterance, matched)) {
      console.log('[Safety] Blocked destructive activation:', { label: text, utterance, matched, reason });
      return false;
    }
  }

  console.log('[Screen Agent] ACTIVATE_ELEMENT request', { reason, id, label: text ?? '' });
  chrome.runtime.sendMessage(
    { target: 'content', type: 'ACTIVATE_ELEMENT', id, text },
    (resp) => {
      if (chrome.runtime.lastError) {
        console.warn('[Screen Agent] ACTIVATE_ELEMENT relay error:', chrome.runtime.lastError.message);
        return;
      }
      console.log('[Screen Agent] ACTIVATE_ELEMENT result', resp);
      if (resp?.success && resp.method === 'click') {
        setTimeout(() => patchActivatedElementToggleState(id, text), ACTIVATION_TOGGLE_PATCH_DELAY_MS);
      }
    }
  );
  return true;
}

function fillFieldViaContent(id, value) {
  return new Promise((resolve) => {
    console.log('[Screen Agent] FILL_FIELD request', { id, value });
    chrome.runtime.sendMessage(
      { target: 'content', type: 'FILL_FIELD', id, value },
      (resp) => {
        if (chrome.runtime.lastError) {
          console.warn('[Screen Agent] FILL_FIELD relay error:', chrome.runtime.lastError.message);
          resolve({ success: false, reason: 'relay_error' });
          return;
        }
        console.log('[Screen Agent] FILL_FIELD result', resp);
        resolve(resp ?? { success: false, reason: 'no_response' });
      }
    );
  });
}

function searchAndSubmitViaContent(input_id, query, submit_id) {
  return new Promise((resolve) => {
    console.log('[Screen Agent] SEARCH_AND_SUBMIT request', { input_id, query, submit_id });
    chrome.runtime.sendMessage(
      { target: 'content', type: 'SEARCH_AND_SUBMIT', input_id, query, submit_id },
      (resp) => {
        if (chrome.runtime.lastError) {
          console.warn('[Screen Agent] SEARCH_AND_SUBMIT relay error:', chrome.runtime.lastError.message);
          resolve({ success: false, reason: 'relay_error' });
          return;
        }
        console.log('[Screen Agent] SEARCH_AND_SUBMIT result', resp);
        resolve(resp ?? { success: false, reason: 'no_response' });
      }
    );
  });
}

async function extractFromPage() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({target: "content",type: "PING"},(pingResp) => {
      if(chrome.runtime.lastError || !pingResp?.ok) {
        chrome.tabs.query({active: true, currentWindow: true}, (tabs) => {
          if(!tabs[0]?.id) {resolve(null); return;}
          chrome.scripting.executeScript(
            {target: {tabId: tabs[0].id}, files:["content.js"]},
            () => {
              if(chrome.runtime.lastError) {resolve(null); return;}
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
        safeAnnounce('Could not navigate to that section.', 'assertive');
        return;
      }
      console.log('[ScreenAgent] SCROLL_TO_XPATH resp:', resp, '\nxpath:', xpath);
      if (resp?.ok) safeAnnounce('Navigating to section.', 'polite');
      if (!resp?.ok) {
        safeAnnounce('Could not navigate to that section.', 'assertive');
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
  chrome.runtime.sendMessage({target: 'content', type: 'WRITE_LIVE_REGION',text}).catch(() => {});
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

function saveTabState(tabId, data) {
  if (!tabId) return;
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

function restoreChatHistory(history) {
  chatLog.innerHTML = '';
  if (!history || history.length === 0) return;
  history.forEach((msg) => {
    appendMsg(msg.role, msg.content, msg.sourceText, msg.sourceXPath, { live: false });
  });
  chatLog.scrollTop = chatLog.scrollHeight;
}

function clearOutline() {
  _lastRenderedSignature = null;
  pageMapContent.innerHTML = '';
  pageMapContent.style.display = 'none';
  pageMapEmpty.style.display = '';
}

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
  const headingSig = (data.headings || []).slice(0, 5).map(h => h.text).join('|');
  const actionSig = (data.keyActionLinks || []).slice(0, 5).map(a => a.text).join('|');
  const linkCount = (data.mainContentLinks || data.links || []).length;
  const linkBucket = Math.floor(linkCount / 5);
  return `${data.url}::${headingSig}::${actionSig}::${linkBucket}`;
}

function setAnalysisMessage(text) {
  const p = pageMapEmpty?.querySelector('p');
  if (p) p.textContent = text;
}

async function handlePageUpdated(nextPageData, { fromCache = false, shouldSpeak = true, forceReplace = false } = {}) {
  if (!nextPageData) return;

  const signature = getPageSignature(nextPageData);
  console.log('[Stale-Debug] handlePageUpdated', {
    url: nextPageData?.url,
    forceReplace,
    fromCache,
    prevSignature: _lastRenderedSignature,
    newSignature: signature,
    signaturesMatch: signature === _lastRenderedSignature,
    willEarlyReturn: (!forceReplace && signature && signature === _lastRenderedSignature),
  });
  // Duplicate PAGE_UPDATED with an unchanged signature should still apply when callers
  // force a refresh (e.g. Tier-2 re-analysis after content_updated, post-activation snapshot).
  if (!forceReplace && signature && signature === _lastRenderedSignature) return;

  if (forceReplace || !pageData || fromCache || pageData.url !== nextPageData.url) {
    clearOutline();
    pageData = nextPageData;
    window.currentPageData = pageData;
    _lastRenderedSignature = signature;
    await renderOutline({ shouldSpeak });
    renderNavPanel(true);
    return;
  }

  console.log('[Stale-Debug] Banner WILL show. Diff:', {
    prevUrl: pageData?.url,
    newUrl: nextPageData?.url,
    prevHeadings: (pageData?.headings || []).slice(0, 3).map(h => h.text),
    newHeadings: (nextPageData?.headings || []).slice(0, 3).map(h => h.text),
    prevKeyActions: (pageData?.keyActionLinks || []).slice(0, 3).map(a => a.text),
    newKeyActions: (nextPageData?.keyActionLinks || []).slice(0, 3).map(a => a.text),
    prevLinkCount: (pageData?.mainContentLinks || pageData?.links || []).length,
    newLinkCount: (nextPageData?.mainContentLinks || nextPageData?.links || []).length,
    prevPrimaryIE: (pageData?.interactiveElements || []).filter(e => e.tier === 'primary').slice(0, 12).map(e => `${e.text}:${e.state || ''}`),
    newPrimaryIE: (nextPageData?.interactiveElements || []).filter(e => e.tier === 'primary').slice(0, 12).map(e => `${e.text}:${e.state || ''}`),
  });
  _pendingPageData = nextPageData;
  showStaleBanner(() => {
    pageData = _pendingPageData;
    _pendingPageData = null;
    window.currentPageData = pageData;
    _lastRenderedSignature = getPageSignature(pageData);
    renderOutline({ shouldSpeak });
    renderNavPanel(true);
    safeAnnounce('Page refreshed.');
  });
}

function requestCurrentPageAnalysis({ silent = false, shouldSpeak = true } = {}) {
  clearAnalysisTimeout();
  if (!silent) setAnalysisMessage('Analyzing the current page…');

  _analysisTimeout = setTimeout(async () => {
    _analysisTimeout = null;
    const extracted = await extractFromPage();
    if (extracted) {
      handlePageUpdated(extracted, { shouldSpeak, forceReplace: true });
      return;
    }
    setAnalysisMessage('Could not read this page. Try refreshing and reopening the panel.');
  }, ANALYSIS_TIMEOUT_MS);

  chrome.runtime.sendMessage({ type: 'REQUEST_CURRENT_PAGE' }, async (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp?.tabId) currentTabId = resp.tabId;
    if (resp?.pageData) {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!activeTab || resp.pageData.url !== activeTab.url) return;
      clearAnalysisTimeout();
      await handlePageUpdated(resp.pageData, { fromCache: !!resp.fromCache, shouldSpeak, forceReplace: true });
    } else if (resp?.ok === false) {
      clearAnalysisTimeout();
      setAnalysisMessage('Could not read this page. Try refreshing and reopening the panel.');
    }
  });
}