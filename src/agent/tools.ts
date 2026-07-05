import { z } from 'zod';
import { jsonrepair } from 'jsonrepair';

// ── Zod schemas (used for runtime validation of parsed LLM arguments) ──────────

const clickElementSchema = z.object({ index: z.number() });
const inputTextSchema = z.object({ index: z.number(), text: z.string() });
const searchSchema = z.object({ index: z.number(), query: z.string() });
const scrollSchema = z.object({ down: z.boolean(), pixels: z.number() });
const navigateToSectionSchema = z.object({ target: z.string() });
const answerQuestionSchema = z.object({ question: z.string() });
const doneSchema = z.object({ message: z.string(), success: z.boolean() });

// ── Discriminated union for all agent actions ──────────────────────────────────

export type AgentAction =
  | { tool: 'click_element'; params: z.infer<typeof clickElementSchema> }
  | { tool: 'input_text'; params: z.infer<typeof inputTextSchema> }
  | { tool: 'search'; params: z.infer<typeof searchSchema> }
  | { tool: 'scroll'; params: z.infer<typeof scrollSchema> }
  | { tool: 'navigate_to_section'; params: z.infer<typeof navigateToSectionSchema> }
  | { tool: 'answer_question'; params: z.infer<typeof answerQuestionSchema> }
  | { tool: 'done'; params: z.infer<typeof doneSchema> };

export const FALLBACK_ACTION: AgentAction = {
  tool: 'done',
  params: { message: 'I could not determine a valid action', success: false },
};

// ── extractJSON ────────────────────────────────────────────────────────────────
// Finds the first balanced {...} JSON object in text, tolerating prose/fences
// that small models may emit despite the system prompt.

function extractJSON(text: string): string | null {
  // Strip markdown code fences (```json ... ``` or ``` ... ```)
  const stripped = text.replace(/```(?:json)?/g, '').trim();

  const start = stripped.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < stripped.length; i++) {
    const ch = stripped[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\' && inString) { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth++;
    if (ch === '}') {
      depth--;
      if (depth === 0) return stripped.slice(start, i + 1);
    }
  }

  return null;
}

// ── dispatchAction ─────────────────────────────────────────────────────────────
// Routes a parsed object to the right Zod schema. Returns null on unknown tool
// or schema validation failure — never throws. Callers decide the fallback.

function dispatchAction(parsed: Record<string, unknown>): AgentAction | null {
  const name = parsed['tool'];
  const args = (parsed['params'] ?? {}) as Record<string, unknown>;
  try {
    switch (name) {
      case 'click_element':
        return { tool: 'click_element', params: clickElementSchema.parse(args) };
      case 'input_text':
        return { tool: 'input_text', params: inputTextSchema.parse(args) };
      case 'search':
        return { tool: 'search', params: searchSchema.parse(args) };
      case 'scroll':
        return { tool: 'scroll', params: scrollSchema.parse(args) };
      case 'navigate_to_section':
        return { tool: 'navigate_to_section', params: navigateToSectionSchema.parse(args) };
      case 'answer_question':
        return { tool: 'answer_question', params: answerQuestionSchema.parse(args) };
      case 'done':
        return { tool: 'done', params: doneSchema.parse(args) };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

// ── parseAction ────────────────────────────────────────────────────────────────
// Two-path parser for small-model JSON sloppiness.
//
// Fast path  — strict extraction + JSON.parse.  Covers well-formed output.
// Repair path — jsonrepair fixes common malformations (missing key close-quote,
//               unquoted keys, trailing commas, single quotes), then re-parses.
//               Only reached when the fast path fails.
//
// Either way the Zod schemas guard semantic correctness; repair is syntax-only.
// Falls to FALLBACK_ACTION only when both paths fail.

export function parseAction(text: string): AgentAction {
  // ── Fast path: strict JSON ─────────────────────────────────────────────────
  const json = extractJSON(text);
  if (json) {
    try {
      const parsed = JSON.parse(json) as Record<string, unknown>;
      const action = dispatchAction(parsed);
      if (action) return action;
    } catch { /* fall through to repair */ }
  }

  // ── Repair path: patch → jsonrepair → re-parse ────────────────────────────
  // Strip fences first so both patch and jsonrepair see clean text.
  try {
    const stripped = text.replace(/```(?:json)?[\w]*/g, '').trim();

    // Phase 0 — chained actions: the model sometimes emits multiple objects
    // back-to-back ({"tool":...}>{"tool":...} or {"tool":...}{"tool":...}).
    // jsonrepair throws outright when handed more than one top-level value,
    // so truncate at the first inter-object boundary before repairing —
    // otherwise a malformed FIRST object combined with a chained second one
    // fails repair entirely instead of recovering the first action.
    const chainBoundary = stripped.search(/}\s*>?\s*\{/);
    const candidate = chainBoundary === -1 ? stripped : stripped.slice(0, chainBoundary + 1);

    // Phase 1 — targeted fix for Qwen's most common malformation:
    // missing closing quote on numeric-valued keys.
    //   {"index: 17}  →  {"index": 17}
    // Matches: after { or , (key position), "word: digits → "word": digits.
    const patched = candidate.replace(/([{,]\s*)"(\w+):\s*(\d+)/g, '$1"$2": $3');

    // Phase 2 — general repair: trailing commas, unquoted keys, single quotes.
    const repaired = jsonrepair(patched);
    const repairedJson = extractJSON(repaired);
    if (repairedJson) {
      const parsed = JSON.parse(repairedJson) as Record<string, unknown>;
      const action = dispatchAction(parsed);
      if (action) {
        console.log('[ScreenAgent] parseAction repaired malformed model JSON:', JSON.stringify(text).slice(0, 120));
        return action;
      }
    }
  } catch { /* repair also failed — fall through */ }

  return FALLBACK_ACTION;
}
