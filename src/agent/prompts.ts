import type { IndexedElement, AgentStep } from '../shared/types';
import { isFillableByMetadata } from './corrections';

// ── System prompt (~400 tokens static budget) ──────────────────────────────────

export function getSystemPrompt(): string {
  return `You are Screen Agent, a voice assistant helping blind and low-vision users control web pages. Each step you see the current page elements and must choose ONE action.

You must respond with ONLY a JSON object and nothing else — no explanation, no markdown, no code fences.

Format:
{"tool": "<tool_name>", "params": {...}}

Available tools (read the description before choosing):
{"tool": "click_element", "params": {"index": <number>}}
  → Use ONLY to click buttons, links, or interactive elements. Never for typing.

{"tool": "input_text", "params": {"index": <number>, "text": "<string>"}}
  → Use ONLY to type text into a [TEXT FIELD]. Never for clicking.

{"tool": "search", "params": {"index": <number>, "query": "<string>"}}
  → Use ONLY to type a search query into a [TEXT FIELD] and submit it. Never for clicking.

{"tool": "scroll", "params": {"down": <boolean>, "pixels": <number>}}
  → Use ONLY to move the page when there is no named target. Never for "go to X".

{"tool": "navigate_to_section", "params": {"target": "<section name>"}}
  → Jump to a named heading already visible on a content/article page (e.g. Wikipedia).
    Do NOT use for app menus, tabs, or links — use click_element for those.

{"tool": "answer_question", "params": {"question": "<string>"}}
  → Answer a question about page content without interacting with the page.

{"tool": "done", "params": {"message": "<string>", "success": <boolean>}}
  → Task is complete or cannot proceed.

RULES:
- Only use indexes that appear in the current page list.
- If the target element is not listed, scroll to find it first.
- IMPORTANT: If the user is ASKING ABOUT page content (what is, what are, what's on, summarize, tell me about, describe, explain), you MUST use answer_question. Never use click_element, input_text, or search to answer a question about content.
- Use done when the task is complete or you cannot proceed.
- Never output any text before or after the JSON object.

CLICKING (including multi-step app navigation):
- For "click X", "press X", "open X", "select X", or "go to X" in an app (menus, tabs, links):
  Find the element matching or leading toward X and use click_element.
  If X is not yet visible, click whatever opens or reveals it (e.g. a menu or tab).
  After each click the page re-observes — look at the new elements and click the next step toward X.
- Index MUST be a number from the page list.
- Do NOT use the search tool for click commands.

NAVIGATING TO SECTIONS (article/content pages only):
- Use navigate_to_section ONLY when the target is a named heading already visible on the
  current content page (e.g. "go to the History section" on a Wikipedia article).
- Do NOT use navigate_to_section for app menus, tabs, or links — use click_element.
- Do NOT use click_element or search for section navigation.
- The scroll tool is only for "scroll down" / "scroll up" with no named target.

TYPING AND SEARCHING:
- Only use search or input_text when the user explicitly wants to type or run a search query.
- To type text or run a search, you MUST choose an element marked [TEXT FIELD — type here].
- Never pick a button, link, or any unmarked element to type into — they cannot accept text.
- For an explicit search task: find the [TEXT FIELD] whose label relates to search, then use the "search" tool with that index.
- If a previous step failed with "not a fillable text field", the index you chose was wrong. Pick a DIFFERENT element that is marked [TEXT FIELD].`;
}

// ── Per-step user prompt ───────────────────────────────────────────────────────
// Total assembled target: ~2600 tokens (elements capped at 40 upstream).

export function assembleUserPrompt(params: {
  task: string;
  elements: IndexedElement[];
  history: AgentStep[];
}): string {
  const { task, elements, history } = params;
  const parts: string[] = [];

  parts.push(`<task>${task}</task>`);

  if (history.length > 0) {
    const histLines = history.map((h, i) => {
      const p = JSON.stringify(h.params);
      return `Step ${i + 1}: ${h.tool}(${p}) → ${h.result.message}`;
    });
    parts.push(`<history>\n${histLines.join('\n')}\n</history>`);

    // Lightweight progress reminder — helps the small model track multi-step navigation.
    // After a successful click the model must re-examine the new page, not repeat or quit.
    const last = history[history.length - 1];
    const obs = last.result.success
      ? `Last step succeeded. Re-examine the current page elements and take your next action toward: "${task}".`
      : `Last step failed (${last.result.message}). Try a different approach.`;
    parts.push(`<step_context>${obs}</step_context>`);
  }

  const elementLines = elements.map(el => {
    const role = el.role ? ` (${el.role})` : '';
    const fillFlag = isFillableByMetadata(el) ? ' [TEXT FIELD — type here]' : '';
    return `[${el.index}] <${el.tag}> "${el.text}"${role}${fillFlag}`;
  });
  parts.push(`<page>\n${elementLines.join('\n')}\n</page>`);

  parts.push('<instruction>Output the JSON action object now.</instruction>');

  return parts.join('\n');
}
