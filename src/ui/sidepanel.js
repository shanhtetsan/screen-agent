// sidepanel.js — main controller for the Screen Agent Side Panel UI
// Mirrors popup.js but adds per-tab state persistence and tab-switch awareness.
// State is saved to chrome.storage.session after every analysis and Q&A turn.

import { initEngine, generateOutline, answerQuestion, getEngineStatus, generateLinkPreview } from '../agent/llm.js';
import { speak, stop as ttsStop, pause as ttsPause, resume as ttsResume, isPaused, loadPrefs, setRate, announce } from '../core/tts.js';
import { init as asrInit, startListening, stopListening, isActive as asrIsActive } from '../core/asr.js';

// ── DOM refs ──────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

const modelBadge      = $('model-badge');
const modelStatus     = $('model-status');
const progressFill    = $('progress-fill');
const loadLabelText   = $('load-label-text');
const loadPct         = $('load-pct');

const tabs            = document.querySelectorAll('.tab');

const outlineEmpty    = $('outline-empty');
const outlineContent  = $('outline-content');
const btnAnalyze      = $('btn-analyze');
const btnAnalyzeNav   = $('btn-analyze-nav');

const chatLog         = $('chat-log');
const chatInput       = $('chat-input');
const btnSend         = $('btn-send');
const btnVoice        = $('btn-voice');
const voiceStatus     = $('voice-status');
const voiceTranscript = $('voice-transcript');

const navEmpty        = $('nav-empty');
const navContent      = $('nav-content');

// ── State ─────────────────────────────────────────────────────────────────────
let pageData    = null;   // extracted page structure
let chatHistory = [];     // { role, content }[]
let currentTabId = null;  // active Chrome tab id — set during boot
let _previewPending = null;    // { url, linkText } when waiting for user choice
let _previewKeyListener = null; // cleanup fn for keyboard handler



function setupTTSControls() {

  const btnPause   = document.getElementById('btn-tts-pause');
  const iconPause  = document.getElementById('icon-pause');
  const iconResume = document.getElementById('icon-resume');
  const speedSlider = document.getElementById('tts-speed');
  const speedLabel  = document.getElementById('tts-speed-label');
  let _rateDebounce = null; // prevent TTS restart on every px of slider drag



  const btnStop = document.getElementById('btn-tts-stop');
  btnStop?.addEventListener('click', () => {
    ttsStop();
    announce('Stopped.', 'assertive');
  });

  btnPause.addEventListener('click', () => {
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

  chrome.storage.local.get('tts_rate', (prefs) => {
    if (prefs.tts_rate) {
      speedSlider.value = prefs.tts_rate;
      speedLabel.textContent = parseFloat(prefs.tts_rate).toFixed(1) + '×';
      speedSlider.setAttribute("aria-valuetext",parseFloat(prefs.tts_rate).toFixed(1)+"times");
    }
  });
}

// ── Boot ──────────────────────────────────────────────────────────────────────
(async () => {
  await loadPrefs();
  setupTabs();
  setupTTSControls();
  setupOutlinePanel();
  setupChatPanel();
  setupNavPanel();
  startModelLoad();

  // Capture the active tab id so we can key session storage correctly
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    currentTabId = tabs[0]?.id ?? null;
  });

  // ── Tab switch listener ────────────────────────────────────────────────────
  // Background broadcasts TAB_SWITCHED whenever the user activates a different
  // tab or a tab finishes loading. We restore saved state or clear for new pages.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type !== 'TAB_SWITCHED') return;

    currentTabId = msg.tabId;

    if (msg.wasAnalyzedBefore) {
      // Restore the previous session for this tab
      chrome.storage.session.get(`tab_${msg.tabId}`, (result) => {
        const saved = result[`tab_${msg.tabId}`];
        if (!saved) return;
        pageData    = saved.pageData    ?? null;
        chatHistory = saved.chatHistory ?? [];
        restoreOutline(saved.outline);
        restoreChatHistory(saved.chatHistory);
        speak('Welcome back. This page was analyzed earlier. Your previous conversation is here.');
      });
    } else {
      // New / unanalyzed page — reset UI
      pageData    = null;
      chatHistory = [];
      clearOutline();
      clearChat();
      speak('New page detected. Click Analyze to get started.');
    }
  });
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
    speak('Screen Agent ready. Local model loaded.', { interrupt: true });
  } else if (status === 'unavailable') {
    modelBadge.textContent = 'heuristic mode';
    speak('Screen Agent ready. Using heuristic mode — WebGPU not available.', { interrupt: true });
  } else {
    modelBadge.textContent = 'heuristic mode';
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
  btnAnalyze.addEventListener('click', runAnalysis);
}

async function runAnalysis() {
  btnAnalyze.disabled = true;
  btnAnalyzeNav && (btnAnalyzeNav.disabled = true);
  btnAnalyze.textContent = 'Analyzing…';

  announce('Analyzing page. Please wait.', 'assertive');

  try {
    pageData = await extractFromPage();
    if(!pageData){
      appendSystemMsg("Could not read this page. Try refreshing and reopening the extension.");
      announce('Could not analyze this page.', 'assertive');
      btnAnalyze.disabled = false;
      btnAnalyze.textContent = "Analyze page";
      btnAnalyzeNav && (btnAnalyzeNav.disabled = false);
      btnAnalyzeNav && (btnAnalyzeNav.textContent = "Analyze page");
      return;
    }
    await renderOutline();
    renderNavPanel(true);
    speak(pageData.gist || "Page analyzed.");

    // Persist state for this tab after analysis
    saveTabState(currentTabId, { pageData, chatHistory, outline: outlineContent.innerHTML });
  } catch (err) {
    console.error(err);
    appendSystemMsg('Failed to extract page content. Try refreshing the page.');
    announce('Could not analyze this page.', 'assertive');
  }

  btnAnalyze.disabled = false;
  btnAnalyze.textContent = 'Re-analyze';
  btnAnalyzeNav && (btnAnalyzeNav.disabled = false);
  btnAnalyzeNav && (btnAnalyzeNav.textContent = 'Re-analyze');
}

async function renderOutline() {
  if (!pageData) return;

  const raw = await generateOutline(pageData);
  const lines = raw.split('\n');
  let gistLine = '';
  const outlineLines = [];

  for (const line of lines) {
    if (line.startsWith('GIST:')) gistLine = line.replace('GIST:', '').trim();
    else if (line.trim().startsWith('-')) outlineLines.push(line);
  }
  pageData.gist = gistLine; // save one-sentence AI summary for TTS

  // Build DOM
  outlineContent.innerHTML = '';

  // Gist card
  if (gistLine) {
    const gistCard = document.createElement('div');
    gistCard.className = 'bg-violet-950 border border-violet-900 border-l-4 border-l-violet-500 rounded-lg px-3 py-2.5 text-sm text-slate-200 leading-relaxed';
    gistCard.innerHTML = `<div class="text-xs font-semibold text-violet-500 uppercase tracking-widest mb-1.5" style="font-family:'IBM Plex Mono',monospace">Page Summary</div>${escHtml(gistLine)}`;
    outlineContent.appendChild(gistCard);

  }

  // Outline tree
  if (outlineLines.length > 0) {
    const tree = document.createElement('div');
    tree.className = 'flex flex-col gap-1';

    outlineLines.forEach(line => {
      const isLevel2 = line.startsWith('  -') || line.startsWith('    -');
      const isLevel3 = line.startsWith('      -');
      const level = isLevel3 ? 3 : isLevel2 ? 2 : 1;
      const text = line.replace(/^\s*-\s*/, '').trim();
      if (!text) return;

      // Find matching heading for jump
      const matchHeading = pageData.headings.find(h =>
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

    outlineContent.appendChild(tree);
  }

  // Fallback: use headings directly if LLM produced nothing
  if (outlineLines.length === 0 && pageData.headings.length > 0) {
    const tree = document.createElement('div');
    tree.className = 'flex flex-col gap-1';
    pageData.headings.slice(0, 10).forEach(h => {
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
    outlineContent.appendChild(tree);
  }

  outlineEmpty.style.display = 'none';
  outlineContent.style.display = 'flex';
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
    chatHistory.push({ role: 'assistant', content: answer });
    speak(answer, { interrupt: true });

    // Persist updated chat history for this tab
    saveTabState(currentTabId, { pageData, chatHistory, outline: outlineContent.innerHTML });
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

// ── Navigate panel ────────────────────────────────────────────────────────────
function setupNavPanel() {
  // btnAnalyzeNav may be null if the nav panel hasn't rendered yet, so we check before adding listener
  btnAnalyzeNav?.addEventListener('click', async () => {
    if (!pageData) pageData = await extractFromPage();
    renderNavPanel();
  });
}

function renderNavPanel(silent = false) {
  if (!pageData) return;
  navContent.innerHTML = '';

  // TTS summary
  const actionCount = (pageData.keyActionLinks || []).length;
  const formCount = (pageData.forms || []).length;
  const contactCount = pageData.contactInfo ? pageData.contactInfo.emails.length + pageData.contactInfo.phones.length : 0;
  const linkCount = (pageData.mainContentLinks || pageData.links || []).length;
 if(!silent){
   announce(
    `Navigate panel. ${actionCount} key action${actionCount !== 1 ? 's' : ''}, ${formCount} form${formCount !== 1 ? 's' : ''}, ${contactCount} contact detail${contactCount !== 1 ? 's' : ''}, ${linkCount} page link${linkCount !== 1 ? 's' : ''}.`,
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

  function emptyNote(msg) {
    const el = document.createElement('p');
    el.className = 'text-xs text-slate-400 italic';
    el.textContent = msg;
    return el;
  }

  // ── Section 1: Key Actions ────────────────────────────────────────────────
  navContent.appendChild(makeSection('Key Actions'));
  const keyLinks = pageData.keyActionLinks || [];
  if (keyLinks.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'flex flex-wrap gap-1.5';
    keyLinks.forEach(link => {
      const chip = document.createElement('button');
      chip.className = 'text-xs px-3 py-1.5 rounded-full border border-[#333333] text-slate-400 bg-[#2a2a2a] hover:bg-violet-600 hover:text-white hover:border-violet-600 transition-colors cursor-pointer';
      chip.textContent = link.text.slice(0, 40);
      chip.setAttribute('aria-label', `Key action: ${link.text}`);
      chip.addEventListener('click', () => { jumpToXPath(link.xpath); speak('Jumping to ' + link.text); });
      chips.appendChild(chip);
    });
    navContent.appendChild(chips);
  } else {
    navContent.appendChild(emptyNote('No key action links found on this page.'));
  }

  // ── Section 2: Forms ─────────────────────────────────────────────────────
  navContent.appendChild(makeSection('Forms'));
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

      navContent.appendChild(wrap);
    });
  } else {
    navContent.appendChild(emptyNote('No forms found on this page.'));
  }

  // ── Section 3: Contact ───────────────────────────────────────────────────
  navContent.appendChild(makeSection('Contact'));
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
    navContent.appendChild(list);
  } else {
    navContent.appendChild(emptyNote('No contact information found on this page.'));
  }

  // ── Section 4: Page Links ────────────────────────────────────────────────
  const contentLinks = pageData.mainContentLinks || pageData.links || [];
  navContent.appendChild(makeSection(`Page Links (${contentLinks.length})`));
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
          speak('Jumping to section: ' + link.text);
        } else {
          jumpToXPath(link.xpath);
          speak('Jumping to: ' + link.text);
        }
      });
      item.addEventListener('keydown', e => { if (e.key === 'Enter') item.click(); });
      list.appendChild(item);
    });
    navContent.appendChild(list);
  } else {
    navContent.appendChild(emptyNote('No content links found on this page.'));
  }

  // ── Section 5: Landmarks & Headings ──────────────────────────────────────
  navContent.appendChild(makeSection('Landmarks'));
  if (pageData.landmarks.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'flex flex-wrap gap-1.5';
    pageData.landmarks.forEach(lm => {
      const chip = document.createElement('button');
      chip.className = 'text-xs px-3 py-1.5 rounded-full border border-teal-900 text-teal-300 bg-teal-950 hover:bg-teal-600 hover:text-white hover:border-teal-600 transition-colors cursor-pointer';
      chip.textContent = lm.label || lm.role;
      chip.setAttribute('aria-label', `Jump to ${lm.role}: ${lm.label}`);
      chip.addEventListener('click', () => { jumpToXPath(lm.xpath); speak('Jumping to ' + lm.label); });
      chips.appendChild(chip);
    });
    navContent.appendChild(chips);
  } else {
    navContent.appendChild(emptyNote('No landmarks found on this page.'));
  }

  if (pageData.headings.length > 0) {
    navContent.appendChild(makeSection('Headings'));
    const chips = document.createElement('div');
    chips.className = 'flex flex-wrap gap-1.5';
    pageData.headings.slice(0, 12).forEach(h => {
      const chip = document.createElement('button');
      chip.className = 'text-xs px-3 py-1.5 rounded-full border border-[#333333] text-slate-400 bg-[#2a2a2a] hover:bg-violet-600 hover:text-white hover:border-violet-600 transition-colors cursor-pointer';
      chip.textContent = `H${h.level} · ${h.text.slice(0, 30)}`;
      chip.setAttribute('aria-label', `Jump to heading: ${h.text}`);
      chip.addEventListener('click', () => { jumpToXPath(h.xpath); speak('Jumping to ' + h.text); });
      chips.appendChild(chip);
    });
    navContent.appendChild(chips);
  }

  navEmpty.style.display = 'none';
  navContent.style.display = 'block';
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
  if (!silent) speak('Cancelled.');
}

function showLinkOptions(href, linkText) {
  cancelLinkPreview(true);
  _previewPending = { url: href, linkText };

  // Switch to Q&A tab so buttons appear in the chat log
  const qaTab = [...tabs].find(t => t.dataset.panel === 'chat');
  qaTab?.click();

  speak(`Link: ${linkText}. Press 1 for quick summary, press 2 to go there, or Escape to cancel.`);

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
    speak('Navigating to ' + linkText);
    chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
      if (activeTabs[0]?.id) chrome.tabs.update(activeTabs[0].id, { url });
    });
    return;
  }

  // choice === 'summary'
  speak('Fetching summary. Please wait.');
  const typing = appendTyping();

  chrome.runtime.sendMessage({ type: 'FETCH_PREVIEW', url }, async (resp) => {
    typing.remove();
    if (chrome.runtime.lastError || !resp?.ok || !resp.data) {
      const msg = 'Could not fetch a summary for that link.';
      appendMsg('assistant', msg);
      speak(msg);
      return;
    }
    const summary = await generateLinkPreview(resp.data);
    appendMsg('assistant', summary);
    speak(summary, { interrupt: true });
  });
}

// ── Per-tab state persistence ─────────────────────────────────────────────────

/**
 * Save current UI state for a tab to chrome.storage.session.
 * @param {number|null} tabId
 * @param {{ pageData: object, chatHistory: object[], outline: string }} data
 */
function saveTabState(tabId, data) {
  if (!tabId) return;
  chrome.storage.session.set({
    [`tab_${tabId}`]: { ...data, analyzedAt: Date.now() }
  });
}

// ── Tab state restore / clear helpers ─────────────────────────────────────────

/** Restore the outline panel from a saved innerHTML snapshot. */
function restoreOutline(outlineHtml) {
  if (!outlineHtml) return;
  outlineContent.innerHTML = outlineHtml;
  outlineEmpty.style.display = 'none';
  outlineContent.style.display = 'flex';
  // Re-attach click handlers are lost on innerHTML restore; nav jump buttons
  // are non-critical for the restore case — user can re-analyze if needed.
  btnAnalyze.textContent = 'Re-analyze';
  btnAnalyzeNav && (btnAnalyzeNav.textContent = 'Re-analyze');
}

/** Re-render chat bubbles from a saved history array. */
function restoreChatHistory(history) {
  chatLog.innerHTML = '';
  if (!history?.length) return;
  history.forEach(({ role, content }) => appendMsg(role, content));
}

/** Reset the outline panel to its empty state. */
function clearOutline() {
  outlineContent.innerHTML = '';
  outlineContent.style.display = 'none';
  outlineEmpty.style.display = '';
  btnAnalyze.textContent = 'Analyze page';
  btnAnalyzeNav && (btnAnalyzeNav.textContent = 'Analyze page');
}

/** Clear the chat log and reset the navigate panel. */
function clearChat() {
  chatLog.innerHTML = '';
  navContent.innerHTML = '';
  navContent.style.display = 'none';
  navEmpty.style.display = '';
}
