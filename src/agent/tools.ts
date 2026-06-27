import { z } from 'zod';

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

const FALLBACK_ACTION: AgentAction = {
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

// ── parseAction ────────────────────────────────────────────────────────────────
// chatComplete() now returns plain text. The model is prompted to output a JSON
// object: {"tool": "<name>", "params": {...}}.
// We extract the first balanced JSON object, then Zod-validate the params.

export function parseAction(text: string): AgentAction {
  try {
    const json = extractJSON(text);
    if (!json) return FALLBACK_ACTION;

    const parsed = JSON.parse(json) as Record<string, unknown>;
    const name = parsed['tool'];
    const args = (parsed['params'] ?? {}) as Record<string, unknown>;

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
        return FALLBACK_ACTION;
    }
  } catch {
    return FALLBACK_ACTION;
  }
}
