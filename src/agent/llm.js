// llm.js — WebLLM wrapper for in-browser inference via WebGPU
// Falls back gracefully with a heuristic summarizer if WebGPU is unavailable.
//
// WebLLM is bundled locally via `npm run build` — no CDN imports at runtime.

import { CreateMLCEngine } from '@mlc-ai/web-llm';

// Fallback model used when onboarding hasn't run yet (modelId key absent from storage)
const FALLBACK_MODEL_ID = 'Llama-3.2-1B-Instruct-q4f32_1-MLC';

let engine = null;
let engineStatus = 'idle'; // idle | loading | ready | error | unavailable

export function getEngineStatus() { return engineStatus; }

/**
 * Initialize WebLLM.  Calls progressCb(pct, label) as model loads.
 * Resolves true on success, false on failure.
 */
export async function initEngine(progressCb) {
  let _loadingPromise = null;
  if (engineStatus === 'ready') return true;
  if (engineStatus === 'loading') {
    // If already loading, return the existing promise to avoid duplicate inits
    return _loadingPromise;
  } 


  // Check WebGPU availability
  if (!navigator.gpu) {
    engineStatus = 'unavailable';
    progressCb && progressCb(100, 'WebGPU not available — using heuristic mode');
    return false;
  }

  // Read the model chosen during onboarding.
  //   modelId === null      → onboarding ran; no capable WebGPU hardware → skip LLM entirely
  //   modelId === undefined → onboarding hasn't run yet → use 1B fallback
  const { modelId } = await new Promise(r => chrome.storage.local.get('modelId', r));
  if (modelId === null) {
    engineStatus = 'unavailable';
    progressCb && progressCb(100, 'No WebGPU model configured — using heuristic mode');
    return false;
  }
  const resolvedModelId = modelId || FALLBACK_MODEL_ID;

 _loadingPromise = (async () => {
   try {
    engineStatus = 'loading';
    progressCb && progressCb(0, 'Initializing local model…');

    engine = await CreateMLCEngine(resolvedModelId, {
      initProgressCallback: (report) => {
        const pct = Math.round((report.progress || 0) * 100);
        progressCb && progressCb(pct, report.text || 'Loading…');
      },
    });

    engineStatus = 'ready';
    progressCb && progressCb(100, 'Model ready');
    return true;
  } catch (err) {
    console.error('[ScreenAgent/LLM]', err);
    engineStatus = 'error';
    progressCb && progressCb(100, 'Model failed to load — using heuristic mode');
    return false;
  }
})();
return _loadingPromise;
}

/**
 * Generate a page outline + gist summary.
 * pageData: { title, url, headings, gistText, segments }
 */
export async function generateOutline(pageData) {
  const prompt = buildOutlinePrompt(pageData);

  if (engineStatus === 'ready' && engine) {
    try {
      const reply = await engine.chat.completions.create({
        messages: [
          { role: 'system', content: SYSTEM_OUTLINE },
          { role: 'user', content: prompt },
        ],
        temperature: 0.2,
        max_tokens: 512,
      });
      return reply.choices[0].message.content.trim();
    } catch (err) {
      console.warn('[ScreenAgent/LLM] outline generation failed, using heuristic', err);
    }
  }

  // Heuristic fallback
  return heuristicOutline(pageData);
}

/**
 * Answer a question grounded in page content.
 * Returns { answer, sourceText, sourceXPath }
 */
export async function answerQuestion(question, pageData, history=[]) {
  // Retrieve best-matching segments
  const context = retrieveSegments(question, pageData.segments, 6);
  const contextStr = context.map((s, i) => `[${i+1}] (${s.tag}): ${s.text}`).join('\n\n');

  if (engineStatus === 'ready' && engine) {
    try {
      const prompt = `Page title: ${pageData.title}\n\nRelevant page sections:\n${contextStr}\n\nQuestion: ${question}`;
      const reply = await engine.chat.completions.create({
        messages: [
          { role: 'system', content: SYSTEM_QA },
          ...history.slice(-4), // last 2 exchanges (4 messages) to stay withing token budget
          { role: 'user', content: prompt },
        ],
        temperature: 0.3,
        max_tokens: 400,
      });
      const answer = reply.choices[0].message.content.trim();
      const best = context[0];
      return { answer, sourceText: best?.text?.slice(0, 80) + '…', sourceXPath: best?.xpath };
    } catch (err) {
      console.warn('[ScreenAgent/LLM] QA failed, using heuristic', err);
    }
  }

  // Heuristic fallback: return best-matching segment as answer
  const best = context[0];
  if (best) {
    return {
      answer: `Based on the page content:\n\n"${best.text.slice(0, 300)}"`,
      sourceText: best.text.slice(0, 80) + '…',
      sourceXPath: best.xpath,
    };
  }
  return {
    answer: "I couldn't find relevant content on this page for your question.",
    sourceText: null,
    sourceXPath: null,
  };
}

// ── Prompts ──────────────────────────────────────────────────────────────────

const SYSTEM_OUTLINE = `You are Screen Agent, an accessibility assistant for blind and low-vision users.
Given page content, produce:
1. A single-sentence "page gist" (10–15 words, starting with "This page ").
2. A structured outline of up to 8 key sections using the headings provided.

Respond ONLY in this exact format:
GIST: <one sentence>
OUTLINE:
- <heading text>
  - <sub-heading if relevant>`;

const SYSTEM_QA = `You are Screen Agent, an accessibility assistant for blind and low-vision users.
Answer questions about a web page concisely and accurately, grounded in the provided page sections.
If the answer is not in the provided sections, say so clearly.
Cite the section number like [1] when referencing content.
Keep answers under 80 words.`;

// ── Helpers ──────────────────────────────────────────────────────────────────

function buildOutlinePrompt(pageData) {
  const headingLines = pageData.headings.slice(0, 20)
    .map(h => `${'  '.repeat(h.level - 1)}H${h.level}: ${h.text}`)
    .join('\n');
  return `Page title: ${pageData.title}\nURL: ${pageData.url}\n\nHeadings:\n${headingLines}\n\nFirst 800 chars of main content:\n${pageData.gistText.slice(0, 800)}`;
}

/**
 * Heuristic outline when LLM is unavailable.
 */
function heuristicOutline(pageData) {
  const lines = pageData.headings.slice(0, 8)
    .map(h => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`)
    .join('\n');

  // Simple gist: first 120 chars of body text
  const gist = pageData.gistText.slice(0, 120).replace(/\n/g, ' ') + '…';

  return `GIST: This page contains: ${gist}\nOUTLINE:\n${lines || '- (No headings found)'}`;
}

/**
 * Naïve keyword-overlap retrieval
 */
function retrieveSegments(query, segments, topK) {
  if (!segments || segments.length === 0) return [];
  const qWords = tokenize(query);
  const scored = segments.map(seg => {
    const sWords = tokenize(seg.text);
    const overlap = qWords.filter(w => sWords.includes(w)).length;
    return { ...seg, score: overlap };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

// function tokenize(str) {
//   return str.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean);
// }

const STOP_WORDS = new Set([
  'the','a','an','is','are','was','were','it','this','that',
  'of','in','to','and','or','for','on','at','by','with',
  'as','be','has','had','have','do','did','will','would',
  'could','should','may','might','from','but','not','what',
  'which','who','how','when','where','there','their','they'
]);

function tokenize(str) {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter(w => w && !STOP_WORDS.has(w));
}

