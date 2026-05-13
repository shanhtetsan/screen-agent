// llm.js — WebLLM wrapper for in-browser inference via WebGPU
// Falls back gracefully with a heuristic summarizer if WebGPU is unavailable.
//
// WebLLM is bundled locally via `npm run build` — no CDN imports at runtime.

import { CreateMLCEngine } from '@mlc-ai/web-llm';
import { announce } from '../core/tts.js';

// Fallback model used when onboarding hasn't run yet (modelId key absent from storage)
const FALLBACK_MODEL_ID = 'Llama-3.2-1B-Instruct-q4f32_1-MLC';

let engine = null;
let engineStatus = 'idle'; // idle | loading | ready | error | unavailable
let _loadingPromise = null; // shared across calls to prevent duplicate inits

// ── Tool calling ──────────────────────────────────────────────────────────────

const TOOL_CALLING_MODELS = new Set([
  'Hermes-2-Pro-Llama-3-8B-q4f16_1-MLC',
  'Hermes-2-Pro-Llama-3-8B-q4f32_1-MLC',
  'Hermes-3-Llama-3.1-8B-q4f16_1-MLC',
  'Hermes-3-Llama-3.1-8B-q4f32_1-MLC',
  'Hermes-2-Pro-Mistral-7B-q4f16_1-MLC',
]);

const TOOLS_SCHEMA = [
  {
    type: "function",
    function: {
      name: "activate_element",
      description: "Activate an interactive element on the page — click a button, follow a link, toggle a checkbox. Use when the user wants to DO something (click, open, toggle, submit, switch, enable, disable, close, delete, navigate). Match intent to the element label by meaning, not exact words.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "The id of the element to activate, from the current turn's element list."
          }
        },
        required: ["id"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "describe_page",
      description: "Answer the user's question about the page without performing any action. Use when the user wants to KNOW something.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The user's question."
          }
        },
        required: ["query"],
        additionalProperties: false
      }
    }
  }
];

const SYSTEM_ROUTER_NATIVE = `You help a blind or low-vision user interact with a web page.

DECISION RULE:
- If the user wants to DO something (click, open, toggle, submit, switch, enable, disable, close, delete, navigate), call activate_element.
- If the user wants to KNOW something (what is on the page, what a button does, where something is), call describe_page.

MATCHING RULE:
Match the user's intent to the element's label by meaning, not exact words.
- "Turn on dark mode" matches an element labeled "Toggle dark mode"
- "Open the menu" matches an element labeled "Show menu"

Only use ids from the current turn's element list. Do not guess ids.
If no element matches, call describe_page.
Respond with a tool call only. Do not add explanatory text.`;

function buildManualSystemPrompt(elements) {
  const toolsJson = JSON.stringify(TOOLS_SCHEMA, null, 2);
  const elementList = elements
    .map(e => `- id: ${e.id} | label: ${e.label} | role: ${e.role}`)
    .join('\n');

  return `You are a helpful assistant that can call relevant functions, when appropriate.
If a user query can be answered using one of the tools listed under 'Available tools', utilize them as described under 'Instructions on tool use'. If none of the listed tools are relevant to respond to the user, ignore the tools and respond naturally in plain language.

# Available tools
- The JSON below lists the functions available to you.

\`\`\`json
${toolsJson}
\`\`\`

# Interactive elements on this page
${elementList}

# Instructions on tool use
If you choose to call one of the functions available to you, ONLY reply in the following format:
  <function>{"name": function name, "parameters": dictionary of argument name and its value}</function>

Here is an example:
  <function>{"name": "activate_element", "parameters": {"id": "sa-1"}}</function>

Reminder:
- Function calls MUST follow the specified format and use BOTH <function> and </function>.
- Required parameters MUST be specified.
- Only call one function at a time.
- When calling a function, do NOT say anything else. ONLY display the function call in the specified format.
- Do not ask for the user's permission to make the function call. Use your judgement and make the call when appropriate.
- Put the entire function call reply on one line.
- Match the user's intent to the element label by meaning, not exact words. "Turn on dark mode" matches "Toggle dark mode".
- Only use ids from the Interactive elements list above. Do not guess ids.`;
}

function extractJsonFromFunctionTags(textContent) {
  const regex = /<function>(.*?)<\/function>/s;
  const match = regex.exec(textContent);
  if (match) {
    try {
      return JSON.parse(match[1]);
    } catch {
      return null;
    }
  }
  return null;
}

async function routeNative(utterance, elements, history) {
  const userContent = `Interactive elements on this page:
${elements.map(e => `- id: ${e.id} | label: ${e.label} | role: ${e.role}`).join('\n')}

User said: "${utterance}"`;

  console.log('[LLM] routeNative');
  console.log('utterance',utterance);
  const t0 = Date.now();
  const reply = await engine.chat.completions.create({
    messages: [
      { role: 'system', content: SYSTEM_ROUTER_NATIVE },
      ...history.slice(-6),
      { role: 'user', content: userContent },
    ],
    tools: TOOLS_SCHEMA,
    tool_choice: 'auto',

    temperature: 0.1,
    max_tokens: 100,
  });

  const message = reply.choices[0].message;

  if (message.tool_calls && message.tool_calls.length > 0) {
    const call = message.tool_calls[0];
    let args;
    try { args = JSON.parse(call.function.arguments); }
    catch { return { fallback: true, reason: 'bad_json' }; }
    return { tool: call.function.name, args };
  }

  if (message.content) return { tool: null, content: message.content.trim() };
  return { fallback: true, reason: 'empty_response' };
}

async function routeManual(utterance, elements, history) {
  const systemPrompt = buildManualSystemPrompt(elements);

  const reply = await engine.chat.completions.create({
    messages: [
      { role: 'system', content: systemPrompt },
      ...history.slice(-6),
      { role: 'user', content: utterance },
    ],
    temperature: 0.1,
    max_tokens: 150,
  });

  const raw = reply.choices[0].message.content?.trim() || '';
  console.log('[Router] raw output:', raw);

  // Primary parser: requires both opening and closing tags
  let result = extractJsonFromFunctionTags(raw);

  // Fallback parser: closing tag may be cut off by max_tokens
  if (!result) {
    const fallbackMatch = raw.match(/<function>(\{.*)/s);
    if (fallbackMatch) {
      try {
        result = JSON.parse(fallbackMatch[1].replace(/<\/function>.*$/s, ''));
      } catch {
        result = null;
      }
    }
  }

  if (result?.name === 'activate_element' && result?.parameters?.id) {
    return { tool: 'activate_element', args: { id: result.parameters.id } };
  }

  if (result?.name === 'describe_page' && result?.parameters?.query) {
    return { tool: 'describe_page', args: { query: result.parameters.query } };
  }

  if (raw && !result) {
    return { tool: null, content: raw };
  }

  return { fallback: true, reason: 'no_function_call' };
}

export async function routeUtterance(utterance, elements, history = []) {
  if (engineStatus !== 'ready' || !engine) {
    return { fallback: true, reason: 'engine_not_ready' };
  }

  try {
    const { modelId } = await new Promise(r => chrome.storage.local.get('modelId', r));
    if (TOOL_CALLING_MODELS.has(modelId)) {
      return await routeNative(utterance, elements, history);
    } else {
      return await routeManual(utterance, elements, history);
    }
  } catch (err) {
    console.warn('[ScreenAgent/LLM] routing failed', err);
    return { fallback: true, reason: 'error' };
  }
}

export function getEngineStatus() { return engineStatus; }

/**
 * Initialize WebLLM.  Calls progressCb(pct, label) as model loads.
 * Resolves true on success, false on failure.
 */
export async function initEngine(progressCb) {
  if (engineStatus === 'ready') return true;
  if (engineStatus === 'loading') {
    return _loadingPromise;
  }

  const { modelDownloaded } = await new Promise(r =>
    chrome.storage.local.get('modelDownloaded', r)
  );
  const isFirstDownload = !modelDownloaded;

  if (!navigator.gpu) {
    engineStatus = 'unavailable';
    progressCb && progressCb(100, 'WebGPU not available — using heuristic mode');
    announce('AI model unavailable. Using built-in mode.', 'assertive');
    return false;
  }

  const { modelId } = await new Promise(r => chrome.storage.local.get('modelId', r));
  if (modelId === null) {
    engineStatus = 'unavailable';
    progressCb && progressCb(100, 'No WebGPU model configured — using heuristic mode');
    announce('AI model unavailable. Using built-in mode.', 'assertive');
    return false;
  }
  const resolvedModelId = modelId || FALLBACK_MODEL_ID;

  _loadingPromise = (async () => {
    try {
      engineStatus = 'loading';
      progressCb && progressCb(0, 'Initializing local model…');
      if (isFirstDownload) announce('Downloading AI model, around 1.5 gigabytes. Please wait.', 'assertive');

      const _announced = new Set();
      engine = await CreateMLCEngine(resolvedModelId, {
        initProgressCallback: (report) => {
          const pct = Math.round((report.progress || 0) * 100);
          progressCb && progressCb(pct, report.text || 'Loading…');
          for (const [threshold, msg] of [
            [25, 'Download 25 percent complete.'],
            [50, 'Download halfway done.'],
            [75, 'Almost there, 75 percent complete.'],
          ]) {
            if (pct >= threshold && !_announced.has(threshold)) {
              _announced.add(threshold);
              if (isFirstDownload) announce(msg, 'polite');
            }
          }
        },
      });

      engineStatus = 'ready';
      if (isFirstDownload) chrome.storage.local.set({ modelDownloaded: true });
      progressCb && progressCb(100, 'Model ready');
      if (isFirstDownload) announce('AI model ready.', 'assertive');
      return true;
    } catch (err) {
      console.error('[ScreenAgent/LLM]', err);
      engineStatus = 'error';
      progressCb && progressCb(100, 'Model failed to load — using heuristic mode');
      if (isFirstDownload) announce('AI model unavailable. Using built-in mode.', 'assertive');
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

  return heuristicOutline(pageData);
}

/**
 * Answer a question grounded in page content.
 * Returns { answer, sourceText, sourceXPath }
 */
export async function answerQuestion(question, pageData, history = []) {
  const lowerQuestion = question.toLowerCase();

  if (Array.isArray(pageData.infoCards) && pageData.infoCards.length > 0) {
    const instructorCard = pageData.infoCards.find(card =>
      /instructor|teacher|professor/i.test(card.label)
    );

    if (instructorCard) {
      const sourceText = instructorCard.text.slice(0, 80) + '…';
      const sourceXPath = instructorCard.xpath;

      if (/name/.test(lowerQuestion) && /instructor|teacher|professor/.test(lowerQuestion) && instructorCard.primaryText) {
        return { answer: `The instructor's name is ${instructorCard.primaryText}.`, sourceText, sourceXPath };
      }
      if (/email/.test(lowerQuestion) && instructorCard.email) {
        return { answer: `The instructor's email is ${instructorCard.email}.`, sourceText, sourceXPath };
      }
      if (/(phone|number|call)/.test(lowerQuestion) && instructorCard.phone) {
        return { answer: `The instructor's phone number is ${instructorCard.phone}.`, sourceText, sourceXPath };
      }
      if (/(office|room|location)/.test(lowerQuestion) && instructorCard.office) {
        return { answer: `The instructor's office is ${instructorCard.office}.`, sourceText, sourceXPath };
      }
    }
  }

  const context = retrieveSegments(question, pageData.segments, 6);
  const contextStr = context.map((s, i) => `[${i + 1}] (${s.tag}): ${s.text}`).join('\n\n');

  let formsContext = '';
  if (pageData.forms && pageData.forms.length > 0) {
    formsContext = '\n\nFORMS ON THIS PAGE:\n' + pageData.forms.map(f => {
      const fields = f.fields.map(field => `  - ${field.label || 'Unlabeled'} (${field.type})`).join('\n');
      const submit = f.submitText ? `  Submit button: ${f.submitText}` : '';
      return `Form: ${f.purpose}\n${fields}\n${submit}`;
    }).join('\n\n');
  } else {
    formsContext = '\n\nFORMS ON THIS PAGE: None detected.';
  }

  let contactContext = '';
  if (pageData.contactInfo) {
    const emails = pageData.contactInfo.emails.join(', ') || 'none';
    const phones = pageData.contactInfo.phones.join(', ') || 'none';
    contactContext = `\n\nCONTACT INFORMATION ON THIS PAGE:\nEmails: ${emails}\nPhones: ${phones}`;
  }

  let interactiveContext = '';
  if (pageData.interactiveElements && pageData.interactiveElements.length > 0) {
    const primary = pageData.interactiveElements
      .filter(e => e.tier === 'primary')
      .slice(0, 30)
      .map(e => {
        const state = e.state ? ` [${e.state}]` : '';
        const role = e.role ? ` (${e.role})` : '';
        return `- ${e.text}${role}${state}`;
      });
    if (primary.length > 0) {
      interactiveContext = '\n\nINTERACTIVE ELEMENTS ON THIS PAGE:\n' + primary.join('\n');
    }
  }

  if (engineStatus === 'ready' && engine) {
    try {
      const prompt = `Page title: ${pageData.title}${formsContext}${contactContext}${interactiveContext}\n\nRelevant page sections:\n${contextStr}\n\nQuestion: ${question}`;
      const reply = await engine.chat.completions.create({
        messages: [
          { role: 'system', content: SYSTEM_QA },
          ...history.slice(-4),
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

/**
 * Generate a 2-3 sentence summary of a linked page for a blind user.
 */
export async function generateLinkPreview(pageData) {
  const prompt = `You are summarizing a webpage for a blind user who wants to decide if they should visit it.

Page title: ${pageData.title}
Page content: ${(pageData.gistText || '').slice(0, 1500)}

Write a 2-3 sentence summary that tells the user what this page is about and whether it is likely relevant to their needs. Be direct and concise. Do not start with "This page".`;

  if (engineStatus === 'ready' && engine) {
    try {
      const result = await engine.chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
        max_tokens: 150,
      });
      return result.choices[0].message.content.trim();
    } catch (err) {
      console.warn('[ScreenAgent/LLM] link preview failed, using heuristic', err);
    }
  }

  return (pageData.gistText || '').slice(0, 200) + '…' || 'Could not generate summary.';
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
Do not include citation markers like [1] or [2] — your answer will be read aloud and they sound like noise.
Keep answers under 80 words. Write in plain, natural sentences.`;

// ── Helpers ──────────────────────────────────────────────────────────────────

function buildOutlinePrompt(pageData) {
  const headingLines = pageData.headings.slice(0, 20)
    .map(h => `${'  '.repeat(h.level - 1)}H${h.level}: ${h.text}`)
    .join('\n');
  return `Page title: ${pageData.title}\nURL: ${pageData.url}\n\nHeadings:\n${headingLines}\n\nFirst 800 chars of main content:\n${pageData.gistText.slice(0, 800)}`;
}

function heuristicOutline(pageData) {
  const lines = pageData.headings.slice(0, 8)
    .map(h => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`)
    .join('\n');
  const gist = pageData.gistText.slice(0, 120).replace(/\n/g, ' ') + '…';
  return `GIST: This page contains: ${gist}\nOUTLINE:\n${lines || '- (No headings found)'}`;
}

function retrieveSegments(query, segments, topK) {
  if (!segments || segments.length === 0) return [];
  const qWords = tokenize(query);
  const scored = segments.map((seg, idx) => {
    const sWords = tokenize(seg.text);
    const overlap = qWords.filter(w => sWords.includes(w)).length;
    return { ...seg, score: overlap, idx };
  });

  const sorted = [...scored].sort((a, b) => b.score - a.score);
  const topMatches = sorted.slice(0, Math.ceil(topK / 2));

  const included = new Set();
  const result = [];

  for (const match of topMatches) {
    if (!included.has(match.idx)) {
      included.add(match.idx);
      result.push(match);
    }
    for (let offset = 1; offset <= 2; offset++) {
      const neighbour = scored[match.idx + offset];
      if (neighbour && !included.has(neighbour.idx)) {
        included.add(neighbour.idx);
        result.push(neighbour);
      }
    }
    if (result.length >= topK) break;
  }

  for (const seg of sorted) {
    if (result.length >= topK) break;
    if (!included.has(seg.idx)) result.push(seg);
  }

  return result.slice(0, topK);
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'it', 'this', 'that',
  'of', 'in', 'to', 'and', 'or', 'for', 'on', 'at', 'by', 'with',
  'as', 'be', 'has', 'had', 'have', 'do', 'did', 'will', 'would',
  'could', 'should', 'may', 'might', 'from', 'but', 'not', 'what',
  'which', 'who', 'how', 'when', 'where', 'there', 'their', 'they'
]);

function tokenize(str) {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter(w => w && !STOP_WORDS.has(w));
}