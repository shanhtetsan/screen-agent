# Screen Agent — Architecture Specification
# This file is the source of truth for every engineering decision in this codebase.
# Read it fully before touching any file.

---

## What This Is

Screen Agent is a Chrome MV3 extension that makes any webpage accessible to blind and
low-vision (BLV) users through voice and natural language. It runs entirely on-device
using WebLLM (no cloud API, no data sent externally). This privacy guarantee is the
core differentiator — BLV users filling medical forms, financial accounts, or benefits
applications never have their data transmitted anywhere.

Two modes:
1. ACTION MODE — user says "fill my email", "click submit", "search for X" → agent acts
2. READING MODE — user asks "what's on this page", "go to the history section" → agent answers

---

## Architecture: ReAct Loop

Adapted from page-agent/browser-use pattern, constrained for 4096-token on-device model.

```
while task not done:
  DOM snapshot → fresh indexed element map
  assemble prompt (system + task + page + last 2 history steps)
  LLM call → one structured action
  execute action
  append result to history
  if action == done or answer_question: break
```

**Why this replaces the old routing architecture:**
The old design tried to classify intent (question vs action vs navigation) in a single
LLM call, then execute the right tool in one shot. This required ACTION_OVERRIDE regexes,
QUESTION_SHAPE detection, routeManual, routeNative, and isQuestionShapedUtterance — all
of which broke on edge cases and required constant patching.

The ReAct loop eliminates all of that. The LLM never classifies intent. It sees the
current page and history, picks ONE concrete next action, executes it, then sees the
result. "Search for wireless headphones" naturally becomes:
- Step 1: input_text into search box
- Step 2: click search button
No routing needed. The loop handles compound tasks automatically.

---

## Token Budget (must stay under 4096 per step)

| Component                        | Tokens  |
|----------------------------------|---------|
| System prompt (static)           | ~400    |
| Current task                     | ~20     |
| Tool schema (6 tools)            | ~300    |
| Page elements (40 cap)           | ~880    |
| History (last 2 steps)           | ~400    |
| Current utterance                | ~20     |
| Safety margin                    | ~576    |
| **Total**                        | **~2600** |

Comfortable under 4096. Never remove the 40-element cap. Never increase history depth
beyond last 3 steps. If a future change pushes estimated tokens above 3500, flag it.

---

## Folder Structure

```
src/
  background/
    index.ts              — MV3 service worker, message relay only
                            Receives messages from sidepanel, forwards to content
                            No business logic here

  content/
    index.ts              — Entry point, message listener, dispatches to handlers
    extraction/
      elements.ts         — DOM element extraction → IndexedElementMap
      headings.ts         — Content heading extraction (scoped, no nav/sidebar)
      segments.ts         — Text segment extraction with parentHeading association
      domTree.ts          — Adapted from page-agent: cursor-based interactivity,
                            in-memory Map<number, Element>, isTopElement check
    actions/
      click.ts            — Full mouse event sequence (mouseenter→mouseover→
                            mousedown→focus→mouseup→click)
      fill.ts             — click-before-fill, native value setter, input+change
                            dispatch. Handles input, textarea, contenteditable.
      scroll.ts           — scrollIntoView, page scroll, container scroll
      search.ts           — fill + auto-submit (form.requestSubmit or Enter key)
    resolver.ts           — getElementByIndex(map, index): HTMLElement
                            Single source of truth for index→element resolution
                            Throws explicitly, never returns null silently

  agent/
    loop.ts               — ReAct loop: observe→think→act→repeat
                            Manages step count, history, abort signal
                            Calls extraction/elements fresh every step
    tools.ts              — Tool definitions (TypeScript, Zod schemas)
                            6 tools: click, input_text, search, scroll,
                            answer_question, done
    llm.ts                — WebLLM engine init, model loading, chat completions
                            Model: Qwen2.5-1.5B-Instruct (better instruction following)
                            Context window: 4096 (hard limit, WASM compiled)
    prompts.ts            — System prompt, user prompt assembly
                            No manual XML function format
                            Uses native tool calling (Qwen supports it)
    qa.ts                 — answer_question implementation
                            Heading-scoped segment retrieval
                            Honest degradation when section has no readable content

  ui/
    sidepanel/
      App.tsx             — Root React component
      components/
        Chat.tsx          — Message history, voice feedback
        Input.tsx         — Voice + text input, mic button
        PageMap.tsx       — Section headings, jump navigation
        ModelStatus.tsx   — Loading indicator, model name badge
      hooks/
        useLoop.ts        — Manages agent loop lifecycle
        usePage.ts        — pageData state (headings, segments)
        useVoice.ts       — webkitSpeechRecognition wrapper
        useAnnounce.ts    — Screen reader announcements (aria-live)
      store/
        index.ts          — Zustand store
                            chat history, page state, loop status, model status

  shared/
    types.ts              — All shared TypeScript interfaces
                            IndexedElement, PageData, AgentStep, ToolResult
                            Never use `any` in shared types
    constants.ts          — MAX_ELEMENTS = 40, MAX_HISTORY_STEPS = 3,
                            SETTLE_DELAY_MS = 300, MODEL_ID string
    messages.ts           — Chrome message type constants
                            EXTRACT_PAGE, EXECUTE_ACTION, GET_STATE
```

---

## DOM Extraction (elements.ts + domTree.ts)

Adapted from page-agent's dom_tree/index.js (MIT licensed, browser-use derived).

### Element Indexing
- Simple incrementing counter, NOT UUIDs stamped on DOM attributes
- `const elementMap = new Map<number, Element>()`
- Rebuilt completely fresh every step (no stale IDs on SPAs)
- `nodeData.ref = node` stores direct DOM reference alongside index
- Resolution: `elementMap.get(index)` → direct Element, no querySelector needed

### Interactivity Detection (priority order)
1. `cursor: pointer` via getComputedStyle — catches custom components, divs with
   click handlers, framework elements. This one check covers ~90% of interactive elements.
2. Tag membership: a, button, input (ALL types), select, textarea, details, summary
3. ARIA role: button, link, menuitem, tab, checkbox, radio, textbox, searchbox, combobox
4. `contenteditable` attribute
5. `onclick` attribute or property
6. Scrollable element detection

### Visibility and Occlusion
- `isElementVisible`: offsetWidth > 0 && offsetHeight > 0 && not hidden/display:none
- `isTopElement`: document.elementFromPoint at center and corners — if element is
  covered by a modal or overlay, it does NOT get indexed. Prevents silent no-ops on
  disabled/covered buttons.
- Viewport check: only elements within viewport + 100px expansion get indexed
  (except for headings which use a wider scan)

### What gets indexed
- Interactive elements (per above) → go into IndexedElementMap
- Headings (h1-h6, content-scoped only) → go into PageData.headings separately
- Text segments with parentHeading → go into PageData.segments separately
- Nav/sidebar/footer headings are EXCLUDED via isInsideChrome() filter

### isInsideChrome filter (for headings)
Excludes any heading whose closest ancestor matches:
`nav, [role="navigation"], aside, [role="complementary"], footer,
[role="contentinfo"], #toc, .navbox, .navtable, .sidebar, .mw-portlet`

---

## Action Execution

### click.ts
Full realistic mouse event sequence — matches what a real user does:
```typescript
element.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
element.focus()
element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
await waitFor(200) // let framework process
```
Never use bare `el.click()` — some React/Vue components listen to mousedown/mouseenter
and won't respond to a synthetic click alone.

### fill.ts
Click-before-fill sequence (page-agent pattern):
```typescript
await click(element)           // initialize framework input state first
nativeSetter.call(el, value)   // bypass React's overridden descriptor
el.dispatchEvent(new Event('input', { bubbles: true }))
el.dispatchEvent(new Event('change', { bubbles: true }))
```
Why click first: React/Vue initialize input internal state on focus/click. Setting
value before the framework initializes causes some frameworks to silently discard it.

Native setter pattern (required for React controlled inputs):
```typescript
const nativeSetter = Object.getOwnPropertyDescriptor(
  HTMLInputElement.prototype, 'value'
).set
nativeSetter.call(element, value)
```

### search.ts
Two-step deterministic sequence, NO second LLM call:
1. fill the search input (using fill.ts)
2. Auto-detect submit mechanism:
   a. If form parent exists: `form.requestSubmit()` (preferred, triggers validation)
   b. Fallback: KeyboardEvent Enter on the input
```typescript
await fill(inputElement, query)
const form = inputElement.closest('form')
if (form) {
  form.requestSubmit ? form.requestSubmit() : form.submit()
} else {
  inputElement.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }))
}
```

### Honest result reporting
Every action returns `{ success: boolean, message: string }`.
- Success message: grounded in actual post-action DOM state
  (re-read el.value after fill, check el.disabled before click)
- Failure message: specific reason, never claim success if action had no effect
- NEVER: "Activated X" when button was disabled
- NEVER: "Filled X" when el.value doesn't match after the write

---

## Agent Loop (loop.ts)

```typescript
async function runLoop(task: string, pageData: PageData): Promise<void> {
  const history: AgentStep[] = []
  let step = 0
  const MAX_STEPS = 10 // enough for compound tasks, not unbounded

  while (step < MAX_STEPS) {
    // 1. Fresh DOM snapshot every step
    const elementMap = await extractElements()

    // 2. Assemble lean prompt
    const prompt = assemblePrompt({
      task,
      elements: elementMap,           // capped at 40
      history: history.slice(-3),     // last 3 steps only
      pageData,                       // headings + segments (static per page load)
    })

    // 3. Single LLM call → one structured action
    const action = await llm.invoke(prompt)

    // 4. Execute
    const result = await executeAction(action, elementMap)

    // 5. Record
    history.push({ action, result })

    // 6. Terminal conditions
    if (action.tool === 'done' || action.tool === 'answer_question') break
    if (!result.success && step > 0) break // don't retry indefinitely

    // 7. Wait for DOM to settle before next observation
    await waitFor(SETTLE_DELAY_MS) // 300ms

    step++
  }
}
```

### Why MAX_STEPS = 10
Enough for: search (2 steps), multi-field form (4-6 steps), section navigation + read (2 steps).
Prevents runaway loops. BLV users get feedback within seconds, not minutes.

### Settle delay
300ms between steps lets React/Vue re-render before the next DOM snapshot.
Without this, the fresh extraction sees stale DOM and the LLM acts on wrong indices.

---

## Tool Definitions (tools.ts)

Seven tools. Adding tools increases token cost and model confusion.

```typescript
tools = [
  {
    name: 'click_element',
    description: 'Click a button, link, or interactive element',
    params: { index: number }
  },
  {
    name: 'input_text',
    description: 'Type text into an input field or text box',
    params: { index: number, text: string }
  },
  {
    name: 'search',
    description: 'Type a search query into a search box and submit it',
    params: { index: number, query: string }
  },
  {
    name: 'scroll',
    description: 'Scroll the page up or down',
    params: { down: boolean, pixels: number }
  },
  {
    name: 'navigate_to_section',
    description: 'Jump to a named heading on a content/article page',
    params: { target: string }
  },
  {
    name: 'answer_question',
    description: 'Answer a question about the page content or navigate to a section',
    params: { question: string }
  },
  {
    name: 'done',
    description: 'Task complete or unable to complete',
    params: { message: string, success: boolean }
  }
]
```

The LLM uses native tool calling (Qwen2.5-1.5B supports it). No XML function tag
parsing. No manual routeManual fallback. No fragile regex parsers.
If tool calling fails (malformed response), log it and call done(success: false).

---

## Q&A and Reading Mode (qa.ts)

When `answer_question` is called, this runs outside the loop:

```typescript
async function answerQuestion(question: string, pageData: PageData): Promise<string> {
  // 1. Detect if question targets a specific section
  const headingMatch = findMatchingHeading(question, pageData.headings)

  // 2. Retrieve segments
  let segments: Segment[]
  if (headingMatch) {
    // Scoped retrieval — only segments under that heading
    segments = pageData.segments.filter(s =>
      s.parentHeading?.text.toLowerCase().includes(headingMatch.text.toLowerCase())
    )
    if (segments.length === 0) {
      // Honest degradation — don't hallucinate "this section is empty"
      return `I couldn't find readable content for the "${headingMatch.text}" section.
              It may use a format I can't read yet, like a table or image.`
    }
  } else {
    // Global keyword retrieval
    segments = retrieveByKeyword(question, pageData.segments, 6)
  }

  // 3. LLM call with segments as context (separate from action loop)
  return await llm.answerFromContext(question, segments, pageData.headings)
}
```

Navigation to a section:
- "go to X section" → findMatchingHeading → SCROLL_TO_XPATH on heading element
- Immediately followed by answer_question for that section
- Both happen in one answer_question tool call from the user's perspective

---

## React UI (ui/sidepanel/)

Build tool: Vite + React + TypeScript
State: Zustand (no Redux, no Context for global state)
Styling: Tailwind CSS (utility classes only, no custom CSS files)

### Component responsibilities
- `App.tsx` — mounts store, renders Chat + Input + PageMap
- `Chat.tsx` — displays message history, auto-scrolls, aria-live for announcements
- `Input.tsx` — mic button, text fallback input, triggers loop on submit
- `PageMap.tsx` — renders heading list, click to jump, voice-navigable
- `ModelStatus.tsx` — shows "Loading AI model..." during WebLLM init

### Accessibility requirements for the UI itself
The sidepanel must be usable by BLV users:
- All interactive elements have aria-labels
- Status changes announced via aria-live="polite"
- Model loading progress announced
- Action results announced immediately after execution
- Never silent — if something happens, the user hears about it

### useLoop.ts hook
```typescript
function useLoop() {
  const [status, setStatus] = useState<'idle'|'running'|'done'>('idle')

  async function submit(utterance: string) {
    setStatus('running')
    const pageData = await getPageData()     // from content script
    await runLoop(utterance, pageData)        // agent loop
    setStatus('idle')
  }

  return { status, submit }
}
```

---

## Chrome MV3 Message Passing

Three message types only. Keep background.ts as a dumb relay.

```typescript
// sidepanel → background → content
EXTRACT_PAGE    // returns PageData (elements, headings, segments)
EXECUTE_ACTION  // { tool, params } → returns { success, message }
GET_STATE       // returns current URL, tab info

// All handlers return true (async response pattern)
// Never use synchronous sendResponse for DOM operations
```

Background.ts does nothing except forward. No business logic in the service worker.
This avoids MV3 service worker lifecycle issues — the service worker can sleep and
wake without losing state because all state lives in the sidepanel's Zustand store.

---

## TypeScript Rules

- `strict: true` in tsconfig — no implicit any
- All exported functions have explicit return types
- All Chrome message handlers typed with discriminated unions
- `shared/types.ts` is the single source of truth for interfaces
- No type assertions (`as X`) except in DOM operations where necessary, with a comment

### Key types
```typescript
interface IndexedElement {
  index: number
  tag: string
  text: string
  role: string | null
  type: string | null    // for inputs
  ref: Element           // direct DOM reference, never serialized
}

interface PageData {
  url: string
  title: string
  elements: IndexedElement[]   // capped at 40, fresh per step
  headings: Heading[]          // content-scoped, cached per page load
  segments: Segment[]          // with parentHeading, cached per page load
}

interface Heading {
  level: number
  text: string
  xpath: string
}

interface Segment {
  tag: string
  text: string
  xpath: string
  parentHeading: { text: string; level: number } | null
}

interface AgentStep {
  tool: string
  params: Record<string, unknown>
  result: { success: boolean; message: string }
}

type ToolResult = { success: boolean; message: string }
```

---

## Build Pipeline

```
Vite + TypeScript + React
  ├── sidepanel entry → dist/sidepanel/
  ├── content entry → dist/content.js
  ├── background entry → dist/background.js
  └── manifest.json copied to dist/
```

No webpack. No separate build steps. `vite build` produces the complete extension.
`vite dev` with HMR for sidepanel UI development (content/background still need
manual reload in chrome://extensions).

---

## What We Learned From the Old Architecture (Do Not Repeat)

1. **No routing layer.** Every bug this week was in or around routing.
   The ReAct loop eliminates routing entirely.

2. **No optimistic success messages.** Always ground success/failure in actual
   post-action DOM state. "Activated X" when the button was disabled broke user trust.

3. **No UUID stamping on DOM nodes.** SPAs re-render and UUIDs go stale.
   In-memory Map rebuilt every step.

4. **No monolithic files.** content.js at 21,000+ lines was impossible to reason about.
   Each module does one thing.

5. **No XML function tag parsing.** The fragile regex parser for Llama's manual routing
   was the source of half the inconsistency bugs. Native tool calling only.

6. **No context overflow.** 4096 is the hard ceiling. The token budget above keeps
   each step at ~2600 tokens. Never add to the prompt without removing something else.

7. **No heading contamination.** Wikipedia sidebar headings are not article headings.
   isInsideChrome() filter is non-negotiable.

8. **Click before fill.** React/Vue need a click event to initialize input state before
   the native value setter works. Skipping this causes silent value-rejection.

9. **Honest degradation over confident lies.** "I couldn't find readable content for
   this section" is better than "This section is empty" when the section exists but
   uses a format we can't read. BLV users cannot visually verify — trust is everything.

---

## Reference Codebases

page-agent (Alibaba, MIT): https://github.com/alibaba/page-agent
  Key files to reference:
  - packages/page-controller/src/dom/dom_tree/index.js  → domTree.ts
  - packages/page-controller/src/actions.ts             → click.ts, fill.ts
  - packages/core/src/PageAgentCore.ts                  → loop.ts
  - packages/core/src/tools/index.ts                    → tools.ts
  - packages/core/src/prompts/system_prompt.md          → prompts.ts

browser-use (MIT): https://github.com/browser-use/browser-use
  page-agent's dom_tree is derived from this. Same patterns.

WebLLM: https://github.com/mlc-ai/web-llm
  Model: Qwen2.5-1.5B-Instruct-q4f16_1-MLC
  Context: 4096 tokens (WASM compiled, cannot be changed without new binary)
  Tool calling: supported natively (no manual XML parsing needed)

---

## Development Order

Phase 1 — Foundation (get a working skeleton)
  1. Vite + TS + React project setup, manifest.json, build pipeline
  2. shared/types.ts and shared/constants.ts
  3. background/index.ts (dumb relay only)
  4. content/extraction/elements.ts (cursor-based, in-memory map)
  5. content/actions/click.ts and fill.ts
  6. content/index.ts (message listener)
  7. agent/llm.ts (WebLLM init, model loading)
  8. Verify: sidepanel can request page extraction and get indexed elements back

Phase 2 — Agent loop
  9. agent/tools.ts (6 tool definitions with Zod schemas)
  10. agent/prompts.ts (system prompt, user prompt assembly)
  11. agent/loop.ts (ReAct loop, 10 steps max)
  12. Verify: "click the sign in button" works end to end

Phase 3 — Full action coverage
  13. content/actions/search.ts
  14. content/extraction/headings.ts and segments.ts
  15. agent/qa.ts (answer_question with heading-scoped retrieval)
  16. Verify: fill form + submit, search on Amazon/YouTube, read Wikipedia sections

Phase 4 — React UI
  17. Zustand store
  18. Chat.tsx, Input.tsx, PageMap.tsx
  19. useVoice.ts (speech recognition)
  20. Accessibility pass (aria-live, labels, announcements)
  21. ModelStatus.tsx (loading indicator)

Phase 5 — Polish
  22. TypeScript strict mode clean-up
  23. Error handling and honest degradation throughout
  24. Performance: DOM cache per extraction pass (WeakMap, from page-agent pattern)
  25. CSUN paper user study preparation

Each phase ends with a working extension. Never break the extension to add a feature.
