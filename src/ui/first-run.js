// first-run.js — Onboarding flow for Screen Agent (Chrome MV3)
//
// Self-contained module: no imports from other src/ files.
// Uses chrome.tts and navigator.mediaDevices.getUserMedia directly.
//
// Five linear steps:
//   0: Welcome → 1: Microphone → 2: Speech Rate → 3: System Check → 4: Ready
//
// Saves four keys to chrome.storage.local:
//   micGranted (bool), speechRate (number), modelId (string|null), onboardingComplete (bool)

// ── State ────────────────────────────────────────────────────────────────────

const state = {
  currentStep: 0,
  selectedRate: 1.0,  // reflects the currently highlighted radio option
  ttsRate:      1.0,  // committed after step-2 confirm; used for all subsequent TTS
  micGranted:   false,
  modelId:      undefined,
};

// ── DOM references (populated in cacheDOMRefs) ───────────────────────────────

let panels   = [];   // Array<HTMLElement> — the five <section> elements
let dots     = [];   // Array<HTMLElement> — the five progress-dot <button>s
let ttsMirror;       // <div id="tts-mirror"> ARIA live region

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Promisify chrome.storage.local.get */
function storageGet(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

/**
 * Speak text via Chrome TTS and mirror it to the assertive ARIA live region.
 *
 * The double-RAF trick clears then sets the live region so that:
 *  - Identical successive utterances re-fire (browsers skip duplicate text).
 *  - Screen readers using aria-live="assertive" interrupt the reading queue.
 *
 * @param {string}   text
 * @param {object}   [opts]
 * @param {number}   [opts.rate]  - TTS rate; defaults to state.ttsRate
 * @param {Function} [opts.onEnd] - Called when TTS playback ends
 */
function tts(text, { rate = state.ttsRate, onEnd } = {}) {
  // Chrome TTS
  chrome.tts.speak(text, {
    rate,
    onEvent(event) {
      if (onEnd && (event.type === 'end' || event.type === 'error')) {
        onEnd();
      }
    },
  });

  // Mirror to ARIA live region (double-RAF so AT sees the new text)
  requestAnimationFrame(() => {
    ttsMirror.textContent = '';
    requestAnimationFrame(() => {
      ttsMirror.textContent = text;
    });
  });
}

// ── Step descriptors ─────────────────────────────────────────────────────────

const steps = [
  {
    id:          'step-0',
    ttsText:     'Welcome to Screen Agent. This short setup takes about one minute. Press Enter or click Begin setup to start.',
    focusTarget: '#btn-begin',
    onEnter:     setupWelcome,
  },
  {
    id:          'step-1',
    ttsText:     'Step 1: Microphone access. Chrome will ask for microphone permission. Please select Allow.',
    focusTarget: '#btn-mic-skip',
    onEnter:     setupMicrophone,
  },
  {
    id:          'step-2',
    ttsText:     'Step 2: Speech rate. Use arrow keys to choose a speed, then press Enter or click Confirm speed.',
    focusTarget: '#rate-normal',
    onEnter:     setupSpeechRate,
  },
  {
    id:          'step-3',
    ttsText:     'Step 3: System check. Checking whether your device supports the on-device AI model.',
    focusTarget: null,
    onEnter:     setupSystemCheck,
  },
  {
    id:          'step-4',
    ttsText:     'Setup complete. Screen Agent is ready to use. This tab will close automatically.',
    focusTarget: null,
    onEnter:     setupReady,
  },
];

// ── Core transition ──────────────────────────────────────────────────────────

/**
 * Transition to step n.
 *
 * Order of operations:
 *  1. Hide the current panel.
 *  2. Update state.currentStep.
 *  3. Show the new panel (remove hidden attribute).
 *  4. Update progress-dot aria-current and visual active class.
 *  5. Run steps[n].onEnter() (may be async; awaited for setup tasks).
 *  6. Speak the step-entry TTS utterance.
 *  7. After 50ms, move focus to the step's primary interactive element.
 *     The delay ensures the layout engine has processed the visibility change.
 */
async function goToStep(n) {
  // 1. Hide current
  if (panels[state.currentStep]) {
    panels[state.currentStep].hidden = true;
  }

  // 2. Update step index
  state.currentStep = n;

  // 3. Show new panel
  panels[n].hidden = false;

  // 4. Update progress dots
  dots.forEach((dot, i) => {
    dot.removeAttribute('aria-current');
    dot.classList.remove('active');
    if (i === n) {
      dot.setAttribute('aria-current', 'step');
    }
  });

  // 5. Focus primary target after brief layout-settle delay
  if (steps[n].focusTarget) {
    setTimeout(() => {
      const el = document.querySelector(steps[n].focusTarget);
      if (el) el.focus();
    }, 50);
  }

  // 6. Run setup logic (may be async).
  //    onEnter may return { ttsText, onEnd } to override the default step TTS
  //    and/or chain a callback after speech ends (e.g. auto-advance).
  //    This prevents a second tts() call from cancelling an onEnd set inside onEnter.
  const stepResult = await steps[n].onEnter();
  const ttsText = stepResult?.ttsText ?? steps[n].ttsText;
  const ttsOpts = stepResult?.onEnd ? { onEnd: stepResult.onEnd } : {};
  tts(ttsText, ttsOpts);
}

// ── Step 0: Welcome ──────────────────────────────────────────────────────────

function setupWelcome() {
  const btn = document.getElementById('btn-begin');
  // { once: true } prevents duplicate listeners if step-0 is somehow re-entered
  btn.addEventListener('click', () => goToStep(1), { once: true });
}

// ── Step 1: Microphone ───────────────────────────────────────────────────────

function setupMicrophone() {
  const statusEl  = document.getElementById('mic-status');
  const retryBtn  = document.getElementById('btn-mic-retry');
  const skipBtn   = document.getElementById('btn-mic-skip');

  // Wire skip button
  skipBtn.addEventListener('click', () => {
    chrome.storage.local.set({ micGranted: false });
    state.micGranted = false;
    goToStep(2);
  }, { once: true });

  // Initiate permission request automatically
  requestMic();

  function requestMic() {
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then(stream => {
        // Stop all tracks immediately — we only need the permission grant
        stream.getTracks().forEach(t => t.stop());

        state.micGranted = true;
        chrome.storage.local.set({ micGranted: true });

        statusEl.textContent = 'Microphone access granted.';
        tts('Microphone access granted. Moving on.');

        // Advance automatically after a brief pause so the user hears the confirmation
        setTimeout(() => goToStep(2), 1800);
      })
      .catch(() => {
        state.micGranted = false;
        statusEl.textContent = 'Microphone access denied.';
        tts('Microphone access was denied. Press Retry microphone to try again, or Continue without microphone to skip.');

        // Show retry button and move focus to it
        retryBtn.hidden = false;
        setTimeout(() => retryBtn.focus(), 50);

        // Retry wires a one-shot click → re-runs requestMic
        retryBtn.addEventListener('click', () => {
          retryBtn.hidden = true;
          statusEl.textContent = '';
          requestMic();
        }, { once: true });
      });
  }
}

// ── Step 2: Speech Rate ──────────────────────────────────────────────────────

function setupSpeechRate() {
  const fieldset  = document.getElementById('rate-fieldset');
  const confirmBtn = document.getElementById('btn-rate-confirm');
  const radios    = [...document.querySelectorAll('input[name="speech-rate"]')];

  // Sync state with the currently checked radio (may be pre-checked "Normal")
  const checked = radios.find(r => r.checked);
  if (checked) state.selectedRate = parseFloat(checked.value);

  // Play a TTS sample at the new rate when the selection changes
  radios.forEach(radio => {
    radio.addEventListener('change', () => {
      state.selectedRate = parseFloat(radio.value);
      tts('Like this speed?', { rate: state.selectedRate });
    });
  });

  // Enter key on the fieldset triggers confirm (Space already selects natively)
  fieldset.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirmRate();
    }
  });

  confirmBtn.addEventListener('click', confirmRate, { once: true });

  function confirmRate() {
    state.ttsRate = state.selectedRate;
    chrome.storage.local.set({ speechRate: state.selectedRate });
    tts('Speech rate saved.', { rate: state.ttsRate });
    setTimeout(() => goToStep(3), 1200);
  }
}

// ── Step 3: System Check ─────────────────────────────────────────────────────

async function setupSystemCheck() {
  const resultEl = document.getElementById('system-check-result');

  // Models ordered by capability; 3 GB buffer threshold selects the larger model.
  const THREE_GB         = 3 * 1024 ** 3;
  const MODEL_3B         = 'Llama-3.2-3B-Instruct-q4f32_1-MLC';
  const MODEL_1B         = 'Llama-3.2-1B-Instruct-q4f32_1-MLC';

  let announcement;

  if (!navigator.gpu) {
    // No WebGPU API at all — extension will use heuristic mode
    state.modelId = null;
    resultEl.textContent = 'No WebGPU support detected. Screen Agent will use heuristic mode.';
    announcement = 'System check complete. Your device does not support WebGPU. Screen Agent will use heuristic mode without the AI model.';
  } else {
    const adapter = await navigator.gpu.requestAdapter().catch(() => null);

    if (!adapter) {
      state.modelId = null;
      resultEl.textContent = 'WebGPU adapter unavailable. Using heuristic mode.';
      announcement = 'System check complete. A WebGPU adapter could not be found. Screen Agent will use heuristic mode.';
    } else if (adapter.limits.maxBufferSize >= THREE_GB) {
      state.modelId = MODEL_3B;
      resultEl.textContent = `Capable GPU detected. Will use the 3B model (${MODEL_3B}).`;
      announcement = 'System check complete. Capable GPU detected. Screen Agent will use the 3 billion parameter model for best results.';
    } else {
      state.modelId = MODEL_1B;
      resultEl.textContent = `GPU detected. Will use the 1B model (${MODEL_1B}).`;
      announcement = 'System check complete. GPU detected. Screen Agent will use the 1 billion parameter model.';
    }
  }

  // Save modelId — null means "no WebGPU", which llm.js distinguishes from
  // undefined (pre-onboarding, use fallback).
  chrome.storage.local.set({ modelId: state.modelId });

  // Return TTS text + onEnd so goToStep speaks it after onEnter resolves,
  // avoiding a second tts() call cancelling our onEnd callback.
  return { ttsText: announcement, onEnd: () => goToStep(4) };
}

// ── Step 4: Ready ────────────────────────────────────────────────────────────

function setupReady() {
  // Mark onboarding complete so the tab never opens again
  chrome.storage.local.set({ onboardingComplete: true });

  const countdownEl = document.getElementById('countdown');
  let seconds = 5;

  countdownEl.textContent = `Closing in ${seconds}…`;

  const timer = setInterval(() => {
    seconds -= 1;
    if (seconds <= 0) {
      clearInterval(timer);
      countdownEl.textContent = 'Closing…';
      window.close();
    } else {
      countdownEl.textContent = `Closing in ${seconds}…`;
    }
  }, 1000);
}

// ── DOM caching ──────────────────────────────────────────────────────────────

function cacheDOMRefs() {
  ttsMirror = document.getElementById('tts-mirror');
  panels    = steps.map(s => document.getElementById(s.id));
  dots      = [...document.querySelectorAll('nav[aria-label="Setup progress"] .dot')];
}

// ── Boot ─────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  // Guard: if onboarding already completed (e.g. page refreshed), close immediately
  const { onboardingComplete } = await storageGet(['onboardingComplete']);
  if (onboardingComplete) {
    window.close();
    return;
  }

  cacheDOMRefs();
  await goToStep(0);
});
