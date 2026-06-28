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
  → Jump to a named heading on a CONTENT/ARTICLE page (Wikipedia, news, documentation).
    ONLY when the page is a long text document with headings like "History", "Overview".
    NEVER use for web apps, dashboards, LMS, course portals, or any page with menus/tabs.
    NEVER use for "go to [name]" tasks involving menus — use click_element for those.

{"tool": "answer_question", "params": {"question": "<string>"}}
  → Answer a question about page content without interacting with the page.

{"tool": "done", "params": {"message": "<string>", "success": <boolean>}}
  → Task is complete, OR you opened all plausible menus and the target never appeared.
    NEVER call done just because the target label is not in the current list — it may be
    hidden inside a collapsed menu that you have not opened yet.

RULES:
- Only use indexes that appear in the current page list.
- If the target element is not in the list: if it might be below the viewport, scroll to find it; if it might be inside a closed menu or dropdown, click that menu to reveal it.
- IMPORTANT: If the user is ASKING ABOUT page content (what is, what are, what's on, summarize, tell me about, describe, explain), you MUST use answer_question. Never use click_element, input_text, or search to answer a question about content.
- Never output any text before or after the JSON object.

CLICKING AND MULTI-STEP APP NAVIGATION:
CRITICAL: If the target is NOT in the current element list, it is hidden inside a collapsed menu or dropdown — DO NOT call done(success:false). You MUST click menus to reveal hidden items.
- For "go to X", "open X", "click X", "press X", "select X":
  1. If X IS visible in the list → click it immediately.
  2. If X is NOT visible → click the menu/tab whose label is SEMANTICALLY closest to X:
       "Grades" or "Gradebook" → look for menus labelled "Assessment", "Grades", "Gradebook"
       "Settings" or "Profile" → look for menus labelled "Settings", "Account", "Tools"
       "Schedule" or "Calendar" → look for menus labelled "Schedule", "Planner", "Calendar"
  3. After opening a menu, look at the NEW elements. If X appeared → click it immediately.
  4. If X did NOT appear → try a DIFFERENT menu. Never re-click the same menu twice in a row.
  5. Only call done(success:false) AFTER you have opened the plausible menus and X never appeared.
- Index MUST be a number from the page list.
- Do NOT use the search tool for click commands.

NAVIGATING TO SECTIONS (article/content pages only):
- Use navigate_to_section ONLY on plain content pages like Wikipedia articles, blog posts,
  or documentation where visible <h2>/<h3> headings mark sections of text.
- NEVER use navigate_to_section on: web apps, LMS (Brightspace, Canvas, Blackboard),
  course portals, dashboards, or any page whose navigation uses menus, tabs, or links.
  On those pages ALWAYS use click_element to reach the destination.
- The scroll tool is only for "scroll down" / "scroll up" with no named destination.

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
      // Strip internal _-prefixed fields (e.g. _clickLabel) — guard metadata, not prompt content.
      const publicParams = Object.fromEntries(
        Object.entries(h.params as Record<string, unknown>).filter(([k]) => !k.startsWith('_')),
      );
      return `Step ${i + 1}: ${h.tool}(${JSON.stringify(publicParams)}) → ${h.result.message}`;
    });
    parts.push(`<history>\n${histLines.join('\n')}\n</history>`);

    // Targeted progress hint for the small model. For clicks specifically, name the
    // element just clicked so the model knows not to click it again.
    const last = history[history.length - 1];
    let obs: string;
    if (last.result.success) {
      const clickLabel = last.tool === 'click_element'
        ? String((last.params as Record<string, unknown>)._clickLabel ?? '')
        : '';
      if (clickLabel) {
        obs = `Last step: you clicked "${clickLabel}" and it succeeded. `
          + `Look at the CURRENT elements below. If your target is now visible, click it. `
          + `Do NOT click "${clickLabel}" again — choose a different element.`;
      } else {
        obs = `Last step succeeded. Re-examine the current page elements and take your next action toward: "${task}".`;
      }
    } else {
      obs = `Last step failed (${last.result.message}). Try a different approach.`;
    }
    parts.push(`<step_context>${obs}</step_context>`);
  }

  // On the very first step of a navigation task, remind the model to open menus
  // rather than immediately giving up. This prevents done(success:false) on step 0
  // when the target is inside a collapsed dropdown that hasn't been opened yet.
  if (history.length === 0 && /\b(go\s+to|open|navigate|find|click)\b/i.test(task)) {
    parts.push(
      `<note>If the target is not directly visible in the list below, it is inside a ` +
      `collapsed menu — click the most relevant menu to reveal it. Do NOT call done yet.</note>`,
    );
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
