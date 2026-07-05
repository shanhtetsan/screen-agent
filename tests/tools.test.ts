/**
 * Tests for parseAction — fast path (well-formed JSON) and repair path
 * (small-model JSON malformations: missing key close-quote, unquoted keys,
 * trailing commas, single quotes).
 *
 * No Chrome APIs, no DOM, no WebLLM — pure function under test.
 */

import { describe, it, expect } from 'vitest';
import { parseAction, FALLBACK_ACTION } from '../src/agent/tools';

// ── Fast path (well-formed JSON) ───────────────────────────────────────────────

describe('parseAction — fast path (well-formed JSON)', () => {
  it('parses click_element', () => {
    const a = parseAction('{"tool":"click_element","params":{"index":17}}');
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(17);
  });

  it('parses input_text', () => {
    const a = parseAction('{"tool":"input_text","params":{"index":3,"text":"hello"}}');
    expect(a.tool).toBe('input_text');
    if (a.tool === 'input_text') {
      expect(a.params.index).toBe(3);
      expect(a.params.text).toBe('hello');
    }
  });

  it('parses search', () => {
    const a = parseAction('{"tool":"search","params":{"index":0,"query":"cats"}}');
    expect(a.tool).toBe('search');
    if (a.tool === 'search') expect(a.params.query).toBe('cats');
  });

  it('parses scroll', () => {
    const a = parseAction('{"tool":"scroll","params":{"down":true,"pixels":300}}');
    expect(a.tool).toBe('scroll');
    if (a.tool === 'scroll') {
      expect(a.params.down).toBe(true);
      expect(a.params.pixels).toBe(300);
    }
  });

  it('parses navigate_to_section', () => {
    const a = parseAction('{"tool":"navigate_to_section","params":{"target":"History"}}');
    expect(a.tool).toBe('navigate_to_section');
    if (a.tool === 'navigate_to_section') expect(a.params.target).toBe('History');
  });

  it('parses answer_question', () => {
    const a = parseAction('{"tool":"answer_question","params":{"question":"what is on this page"}}');
    expect(a.tool).toBe('answer_question');
  });

  it('parses done true', () => {
    const a = parseAction('{"tool":"done","params":{"message":"Done","success":true}}');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') {
      expect(a.params.success).toBe(true);
      expect(a.params.message).toBe('Done');
    }
  });

  it('parses done false', () => {
    const a = parseAction('{"tool":"done","params":{"message":"Could not","success":false}}');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') expect(a.params.success).toBe(false);
  });

  it('ignores leading prose and extracts the JSON block', () => {
    const a = parseAction('Sure, here is the action: {"tool":"click_element","params":{"index":5}}');
    expect(a.tool).toBe('click_element');
  });

  it('strips markdown code fence and parses', () => {
    const a = parseAction('```json\n{"tool":"click_element","params":{"index":2}}\n```');
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(2);
  });
});

// ── Repair path (malformed JSON from small model) ──────────────────────────────

describe('parseAction — repair path (malformed JSON)', () => {
  it('THE MAIN BUG: missing key close-quote {"index: 17} → click_element index 17', () => {
    // Model emits {"tool": "click_element", "params": {"index: 17}}
    // — "index" is missing its closing quote, making the key string leak into the value.
    const a = parseAction('{"tool": "click_element", "params": {"index: 17}}');
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(17);
  });

  it('repairs trailing comma before closing brace', () => {
    const a = parseAction('{"tool":"done","params":{"message":"ok","success":true,}}');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') expect(a.params.success).toBe(true);
  });

  it('repairs trailing comma in params of click_element', () => {
    const a = parseAction('{"tool":"click_element","params":{"index":5,}}');
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(5);
  });

  it('repairs unquoted keys at the top level', () => {
    const a = parseAction('{tool: "click_element", params: {index: 5}}');
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(5);
  });

  it('repairs single-quoted strings', () => {
    const a = parseAction("{'tool':'click_element','params':{'index':3}}");
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(3);
  });

  it('repairs missing key close-quote on input_text params', () => {
    // {"index: 3, "text": "hello"} — index key loses its closing quote
    const a = parseAction('{"tool":"input_text","params":{"index: 3,"text":"hello"}}');
    expect(a.tool).toBe('input_text');
    if (a.tool === 'input_text') {
      expect(a.params.index).toBe(3);
      expect(a.params.text).toBe('hello');
    }
  });
});

// ── Chained actions: model emits multiple {...} objects in one turn ────────────
// The ReAct loop expects exactly one action per step, so only the first object
// should ever be executed, regardless of what follows it.

describe('parseAction — chained/multiple actions in one response', () => {
  it('fast path: well-formed chain executes only the first action', () => {
    const a = parseAction(
      '{"tool":"click_element","params":{"index":5}}>{"tool":"done","params":{"message":"done","success":true}}',
    );
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(5);
  });

  it('fast path: chain with no separator between objects', () => {
    const a = parseAction(
      '{"tool":"scroll","params":{"down":true,"pixels":300}}{"tool":"done","params":{"message":"scrolled","success":true}}',
    );
    expect(a.tool).toBe('scroll');
  });

  it('fast path: chain of three actions still executes only the first', () => {
    const a = parseAction(
      '{"tool":"input_text","params":{"index":2,"text":"hi"}}>'
        + '{"tool":"click_element","params":{"index":3}}>'
        + '{"tool":"done","params":{"message":"ok","success":true}}',
    );
    expect(a.tool).toBe('input_text');
    if (a.tool === 'input_text') expect(a.params.text).toBe('hi');
  });

  it('repair path: malformed FIRST object chained with a second object still recovers the first action', () => {
    // Regression test: jsonrepair throws on multi-value input, so a malformed
    // first object combined with a chained second one used to fall all the
    // way through to FALLBACK_ACTION instead of recovering "click_element".
    const a = parseAction(
      '{"tool": "click_element", "params": {"index: 5}}>{"tool": "done", "params": {"message": "done", "success": true}}',
    );
    expect(a.tool).toBe('click_element');
    if (a.tool === 'click_element') expect(a.params.index).toBe(5);
  });
});

// ── Honest failure: fallback for genuinely invalid output ──────────────────────

describe('parseAction — FALLBACK_ACTION on genuinely invalid output', () => {
  const FALLBACK_MSG = 'I could not determine a valid action';

  it('returns FALLBACK for empty string', () => {
    const a = parseAction('');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') {
      expect(a.params.success).toBe(false);
      expect(a.params.message).toBe(FALLBACK_MSG);
    }
  });

  it('returns FALLBACK for pure prose (no JSON)', () => {
    const a = parseAction('I cannot determine the right action to take.');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') expect(a.params.success).toBe(false);
  });

  it('returns FALLBACK for repaired-but-schema-invalid: unknown tool name', () => {
    const a = parseAction('{"tool":"fly","params":{}}');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') {
      expect(a.params.success).toBe(false);
      expect(a.params.message).toBe(FALLBACK_MSG);
    }
  });

  it('returns FALLBACK for repaired-but-schema-invalid: click_element missing index', () => {
    const a = parseAction('{"tool":"click_element","params":{}}');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') expect(a.params.success).toBe(false);
  });

  it('returns FALLBACK for repaired-but-schema-invalid: done missing success field', () => {
    const a = parseAction('{"tool":"done","params":{"message":"ok"}}');
    expect(a.tool).toBe('done');
    if (a.tool === 'done') expect(a.params.message).toBe(FALLBACK_MSG);
  });

  it('returns FALLBACK for scroll with wrong types', () => {
    const a = parseAction('{"tool":"scroll","params":{"down":"yes","pixels":"big"}}');
    expect(a.tool).toBe('done');
  });
});
