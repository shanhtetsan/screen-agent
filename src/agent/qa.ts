import { chatComplete } from './llm';
import type { Heading, Segment } from '../shared/types';

const SUMMARY_CONTEXT_CHAR_BUDGET = 10000;

// ── Ordinal heading resolution ─────────────────────────────────────────────────
// Parses "heading 2", "heading three", "second heading", "3rd heading" → 1-based index.

const WORD_TO_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const ORD_TO_NUM: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
  sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};

export function parseHeadingOrdinal(target: string): number | null {
  const t = target.toLowerCase().trim();

  // "heading 3" / "heading 12"
  const numM = t.match(/\bheading\s+(\d+)\b/);
  if (numM) return parseInt(numM[1], 10);

  // "heading two" / "heading five"
  const wordM = t.match(/\bheading\s+(one|two|three|four|five|six|seven|eight|nine|ten)\b/);
  if (wordM) return WORD_TO_NUM[wordM[1]] ?? null;

  // "second heading" / "3rd heading"
  const ordM = t.match(
    /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\s+heading\b/,
  );
  if (ordM) {
    const ord = ordM[1];
    if (ORD_TO_NUM[ord]) return ORD_TO_NUM[ord];
    const m = ord.match(/^(\d+)/);
    if (m) return parseInt(m[1], 10);
  }

  return null;
}

// ── Heading match ──────────────────────────────────────────────────────────────
// Four tiers in descending priority:
//   1. Exact normalized match
//   2. Query contains the full heading label (e.g. "go to History")
//   3. Heading label contains the full query (e.g. query "roman" → "Roman Barcelona")
//   4. Flexible: every significant query word appears in the heading (paraphrases)

// Stopwords stripped before tier 4 so "go to Roman" leaves sigWords=["roman"]
// and correctly matches "Roman Barcelona".
const NAV_STOPWORDS = new Set([
  'go', 'navigate', 'jump', 'scroll', 'open', 'show', 'find', 'get', 'tell',
  'the', 'a', 'an', 'and', 'or', 'in', 'of', 'is', 'its', 'to', 'for',
  'me', 'my', 'heading', 'please', 'now',
]);

export function findMatchingHeading(question: string, headings: Heading[]): Heading | null {
  if (headings.length === 0) return null;

  // Ordinal resolution first: "heading 2" → headings[1]
  const ordinal = parseHeadingOrdinal(question);
  if (ordinal !== null && ordinal >= 1 && ordinal <= headings.length) {
    return headings[ordinal - 1];
  }

  const norm = (s: string) =>
    s.toLowerCase()
      .replace(/[‐-―]/g, '-')
      .replace(/\bsection\b/g, '')
      .replace(/[^\w\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const q = norm(question);
  let best: Heading | null = null;
  let bestScore = 0;

  // Pre-compute significant content words for tier 4.
  const sigWords = q.split(/\s+/).filter(w => w.length >= 3 && !NAV_STOPWORDS.has(w));

  for (const h of headings) {
    const hl = norm(h.text);
    if (!hl) continue;

    let score = 0;
    if (q === hl)                              { score = 1000 + hl.length; }
    else if (q.includes(hl))                   { score = 500  + hl.length; }
    else if (hl.includes(q) && q.length >= 3)  { score = 300  + q.length;  }
    else if (
      sigWords.length > 0 &&
      sigWords.every(w => hl.includes(w))
    )                                          { score = 200  + sigWords.length * 10; }

    if (score > bestScore) { best = h; bestScore = score; }
  }

  return best;
}

// ── Outline-question detection ────────────────────────────────────────────────

export function isOutlineQuestion(question: string): boolean {
  return /\b(sections?|outline|topics?|table of contents?|on (this |the )?page|structure|overview|headings?)\b/i.test(
    question,
  );
}

// ── Length-constraint parsing ────────────────────────────────────────────────
// Small on-device models routinely ignore length instructions that only live
// in the prompt text ("summarize this page in 10 words" → a full paragraph
// anyway) — confirmed live. So a length constraint parsed from the question
// clamps chatComplete's max_tokens directly, which actually enforces it,
// rather than relying solely on the model to self-limit.

const LENGTH_WORD_TO_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

// Phrase → target word count, checked as substrings against the lowercased
// question. Order matters: more specific phrases first so e.g. "one sentence"
// doesn't fall through to a looser match.
const BRIEF_WORD_TARGETS: Array<[string, number]> = [
  ['one word', 3],
  ['a word', 3],
  ['one sentence', 20],
  ['a sentence', 20],
  ['briefly', 30],
  ['brief', 30],
  ['concisely', 30],
  ['concise', 30],
  ['short answer', 30],
  ['in short', 30],
];

// Parses an explicit word-count target from phrasing like "in 10 words",
// "in about five words", "briefly", "one sentence". Returns null when the
// question carries no length constraint at all.
export function parseLengthConstraintWords(question: string): number | null {
  const q = question.toLowerCase();

  const numM = q.match(/\b(\d+)\s+words?\b/);
  if (numM) return parseInt(numM[1], 10);

  const wordNumM = q.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+words?\b/);
  if (wordNumM) return LENGTH_WORD_TO_NUM[wordNumM[1]] ?? null;

  for (const [phrase, words] of BRIEF_WORD_TARGETS) {
    if (q.includes(phrase)) return words;
  }

  return null;
}

const TOKENS_PER_WORD = 1.3; // rough average for English text
const LENGTH_CONSTRAINT_BUFFER = 1.4; // headroom so the model can land on a full sentence
const LENGTH_CONSTRAINT_MIN_TOKENS = 12; // enough for a handful of words plus punctuation

// Converts a target word count into a max_tokens clamp. Generous enough that
// the model isn't cut off mid-word, tight enough that "in 10 words" can't
// balloon into a paragraph.
export function wordsToMaxTokens(words: number): number {
  return Math.max(LENGTH_CONSTRAINT_MIN_TOKENS, Math.ceil(words * TOKENS_PER_WORD * LENGTH_CONSTRAINT_BUFFER));
}

function lengthDirective(targetWords: number | null): string {
  if (targetWords === null) return '';
  return `\n\nRespond in no more than ${targetWords} words. Do not pad the response to reach that length — shorter is fine if it fully answers.`;
}

// ── Summary intent detection ─────────────────────────────────────────────────

export function isSummaryRequest(question: string): boolean {
  return (
    /\b(summarize|summary|overview)\b/i.test(question) ||
    /\bwhat(?:'s| is)\s+(this|the)\s+(page|article|document|site)\s+about\b/i.test(question) ||
    /\bexplain\s+(this|the)\s+(page|article|document|site)\b/i.test(question) ||
    /\btell\s+me\s+about\s+(this|the)\s+(page|article|document|site)\b/i.test(question)
  );
}

// ── Stopwords ─────────────────────────────────────────────────────────────────

const STOPWORDS = new Set([
  'what', 'which', 'where', 'when', 'who', 'how', 'does', 'this', 'that',
  'with', 'from', 'have', 'about', 'page', 'section', 'tell', 'list', 'show',
  'some', 'there', 'these', 'those', 'more', 'than', 'also', 'they', 'their',
  'been', 'will', 'into', 'such', 'over', 'after', 'here', 'just', 'like',
  'your', 'give', 'them', 'only', 'then', 'very', 'said', 'each', 'make',
  'find', 'know', 'want', 'main', 'most', 'much', 'many',
]);

// ── Keyword retrieval ─────────────────────────────────────────────────────────

export function retrieveByKeyword(question: string, segments: Segment[]): Segment[] {
  const keywords = question
    .toLowerCase()
    .split(/\W+/)
    .filter(w => w.length > 3 && !STOPWORDS.has(w));

  if (keywords.length === 0) return segments.slice(0, 6);

  const scored = segments
    .map(s => ({ s, score: keywords.filter(w => s.text.toLowerCase().includes(w)).length }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ s }) => s);

  if (scored.length < 3) {
    const alreadyIncluded = new Set(scored);
    const lead = segments.filter(s => !alreadyIncluded.has(s)).slice(0, 6 - scored.length);
    return [...scored, ...lead];
  }

  return scored;
}

// ── Section filter: match segments to a heading ───────────────────────────────
// Primary key: xpath (same DOM node = same heading, regardless of text normalization).
// Fallback: bidirectional text includes (handles cache-miss edge cases where xpath
// was not yet stored on older cached segments).

function segmentsBelongToHeading(segments: Segment[], heading: Heading): Segment[] {
  const hl = heading.text.toLowerCase();
  return segments.filter(s => {
    if (!s.parentHeading) return false;
    // Primary: xpath identity
    if (s.parentHeading.xpath && s.parentHeading.xpath === heading.xpath) return true;
    // Fallback: bidirectional text includes (case-insensitive)
    const ph = s.parentHeading.text.toLowerCase();
    return ph.includes(hl) || hl.includes(ph);
  });
}

// ── Flattened list detection (summary-context input sanitization) ───────────
// Wikipedia infobox tables (trophy years, season-by-season stats, etc.) are
// sometimes extracted as a single segment of raw comma-joined values, e.g.
// "1930, 1936, 1950, 1971, ...". Feeding that verbatim into a small on-device
// model's context causes pattern-continuation degeneration: the model sees a
// repeating token pattern in its own context and keeps extending it instead
// of summarizing. retrieveByKeyword's 6-segment curation naturally avoids
// pulling in whole tables like this; buildSummaryContext's raw 10k-char
// budget does not, so detection has to happen before the text is included.

const FLATTENED_LIST_MIN_ITEMS = 8;
const FLATTENED_LIST_ITEM_MAX_LENGTH = 20;
const FLATTENED_LIST_NUMERIC_THRESHOLD = 0.7;
const FLATTENED_LIST_SHORT_ITEM_THRESHOLD = 0.85;

function splitListItems(text: string): string[] {
  return text.split(/,\s*/).map(s => s.trim()).filter(Boolean);
}

function isShortNumericToken(item: string): boolean {
  return /^\d{1,4}(?:[-–]\d{1,4})?(?:st|nd|rd|th)?$/.test(item);
}

export function isFlattenedListSegment(text: string): boolean {
  const items = splitListItems(text);
  if (items.length < FLATTENED_LIST_MIN_ITEMS) return false;

  const numericFraction = items.filter(isShortNumericToken).length / items.length;
  if (numericFraction >= FLATTENED_LIST_NUMERIC_THRESHOLD) return true;

  const shortFraction =
    items.filter(i => i.length > 0 && i.length <= FLATTENED_LIST_ITEM_MAX_LENGTH).length / items.length;
  if (items.length >= 12 && shortFraction >= FLATTENED_LIST_SHORT_ITEM_THRESHOLD) return true;

  return false;
}

export function compressFlattenedList(text: string): string {
  const items = splitListItems(text);
  const numericItems = items.filter(isShortNumericToken);

  if (numericItems.length / items.length >= FLATTENED_LIST_NUMERIC_THRESHOLD) {
    const nums = numericItems.map(i => parseInt(i, 10)).filter(n => !Number.isNaN(n));
    if (nums.length >= 2) {
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      return `[list of ${items.length} similar numeric entries, ranging ${min}-${max}]`;
    }
  }

  return `[list of ${items.length} similar repeated items, e.g. "${items[0]}"]`;
}

function sanitizeForSummaryContext(text: string): string {
  return isFlattenedListSegment(text) ? compressFlattenedList(text) : text;
}

// ── Document summarization ───────────────────────────────────────────────────

function buildSummaryContext(segments: Segment[]): { contextText: string; usedSegments: number } {
  const parts: string[] = [];
  let chars = 0;

  for (const segment of segments) {
    const raw = segment.text.trim();
    if (!raw) continue;
    const text = sanitizeForSummaryContext(raw);

    const nextLength = chars === 0 ? text.length : chars + 2 + text.length;
    if (nextLength > SUMMARY_CONTEXT_CHAR_BUDGET) {
      if (parts.length === 0) {
        parts.push(text.slice(0, SUMMARY_CONTEXT_CHAR_BUDGET));
      }
      break;
    }

    parts.push(text);
    chars = nextLength;
  }

  return { contextText: parts.join('\n\n'), usedSegments: parts.length };
}

export async function summarizePage(
  pageData: { segments: Segment[] },
  targetWords: number | null = null,
): Promise<string> {
  console.log('[ScreenAgent:summary] Summary request detected (full-page)');
  console.log('[ScreenAgent:summary] Total segments:', pageData.segments.length);

  const { contextText, usedSegments } = buildSummaryContext(pageData.segments);

  console.log('[ScreenAgent:summary] Context characters:', contextText.length);
  console.log('[ScreenAgent:summary] Context segments used:', usedSegments);

  if (!contextText) {
    return "I couldn't find readable page content to summarize.";
  }

  const answer = await chatComplete(
    [
      {
        role: 'system',
        content:
          'You are summarizing a web page for a blind or low-vision user.\n\n'
          + 'Produce a concise but informative overview.\n\n'
          + 'Include:\n'
          + '- what the page is about\n'
          + '- the most important topics\n'
          + '- major people, places, or concepts\n'
          + '- avoid unnecessary detail\n'
          + '- do not invent information\n'
          + '- only use the provided page content.\n\n'
          + 'If the content contains a long list of similar repeated items (years, statistics, '
          + 'table rows), describe the pattern briefly instead of listing every item.'
          + lengthDirective(targetWords),
      },
      {
        role: 'user',
        content: `Summarize this page.\n\nPage content:\n${contextText}`,
      },
    ],
    'qa',
    targetWords !== null ? { maxTokens: wordsToMaxTokens(targetWords) } : undefined,
  );

  return answer.trim() || "I couldn't summarize this page from the available content.";
}

// ── Section-scoped summarization ─────────────────────────────────────────────
// Same budget and prompt shape as summarizePage, but built only from segments
// under the matched heading — so "summarize the Awards section" doesn't pull
// in the rest of the page.

export async function summarizePageSection(
  heading: Heading,
  segments: Segment[],
  targetWords: number | null = null,
): Promise<string> {
  console.log('[ScreenAgent:summary] Summary request detected (section):', heading.text);
  console.log('[ScreenAgent:summary] Section segments:', segments.length);

  const { contextText, usedSegments } = buildSummaryContext(segments);

  console.log('[ScreenAgent:summary] Context characters:', contextText.length);
  console.log('[ScreenAgent:summary] Context segments used:', usedSegments);

  if (!contextText) {
    return `I couldn't find readable content for the "${heading.text}" section. It may use a format I can't read yet, like a table or image.`;
  }

  const answer = await chatComplete(
    [
      {
        role: 'system',
        content:
          'You are summarizing one section of a web page for a blind or low-vision user.\n\n'
          + 'Produce a concise but informative overview of ONLY this section.\n\n'
          + 'Include:\n'
          + '- what the section covers\n'
          + '- the most important points\n'
          + '- major people, places, or concepts\n'
          + '- avoid unnecessary detail\n'
          + '- do not invent information\n'
          + '- only use the provided section content.\n\n'
          + 'If the content contains a long list of similar repeated items (years, statistics, '
          + 'table rows), describe the pattern briefly instead of listing every item.'
          + lengthDirective(targetWords),
      },
      {
        role: 'user',
        content: `Summarize the "${heading.text}" section.\n\nSection content:\n${contextText}`,
      },
    ],
    'qa',
    targetWords !== null ? { maxTokens: wordsToMaxTokens(targetWords) } : undefined,
  );

  return answer.trim() || `I couldn't summarize the "${heading.text}" section from the available content.`;
}

// ── Directional scroll routing ────────────────────────────────────────────────
// Called by the loop's navigate_to_section handler before doing heading lookup.
// Returns a scroll specification when the user said "go to top/bottom/up/down",
// or null when the target is a real section name.

export interface DirectionalScroll {
  params: { down: boolean; pixels: number };
  successMessage: string;
}

export function resolveDirectionalScroll(target: string): DirectionalScroll | null {
  // Strip punctuation, lowercase, split into tokens
  const words = new Set(
    target.toLowerCase().replace(/[^a-z\s]/g, '').trim().split(/\s+/).filter(Boolean),
  );

  if (words.has('bottom') || words.has('end')) {
    return { params: { down: true, pixels: 999999 }, successMessage: 'Scrolled to the bottom of the page.' };
  }
  if (words.has('top') || words.has('beginning') || words.has('start')) {
    return { params: { down: false, pixels: 999999 }, successMessage: 'Scrolled to the top of the page.' };
  }
  if (words.has('down')) {
    return { params: { down: true, pixels: 0 }, successMessage: 'Scrolled down.' };
  }
  if (words.has('up')) {
    return { params: { down: false, pixels: 0 }, successMessage: 'Scrolled up.' };
  }
  return null;
}

// ── answerQuestion ─────────────────────────────────────────────────────────────

// `source` names the single segment an answer was grounded to — deliberately
// narrow. It is set ONLY when heading-scoped retrieval (segmentsBelongToHeading)
// resolves to exactly one segment: the one case where the model's context
// contained a single, identifiable piece of page content and nothing else.
// Every other path returns `source: null`, honestly:
//   - summaries and outline answers always synthesize across many segments
//     by design (see buildSummaryContext) — there is no single source to name
//   - a heading match with more than one segment has no way to tell which of
//     those segments the final wording actually drew from
//   - keyword retrieval (retrieveByKeyword) always returns 3-6 segments
//     regardless of relevance (see its backfill logic below), so `.length`
//     is never a usable single-source signal there either
// Even in the one case where `source` is set, this is NOT a verified,
// generation-time citation — there's no way to inspect what the model
// actually attended to internally, and it can still paraphrase, omit, or
// (rarely) drift from the given text. What IS true, and all this claims, is
// that this was the only segment retrieved and handed to the model as
// context for this specific answer.
export interface AnswerResult {
  answer: string;
  source: Segment | null;
}

export async function answerQuestion(
  question: string,
  pageData: { headings: Heading[]; segments: Segment[] },
): Promise<AnswerResult> {
  // 1. Resolve heading match first — summary requests need this to scope
  //    correctly (e.g. "summarize the Awards section" should not pull in
  //    the rest of the page).
  const heading = findMatchingHeading(question, pageData.headings);

  // Explicit length constraints ("in 10 words", "briefly") clamp max_tokens
  // directly rather than relying on the model to self-limit from prompt text
  // alone — confirmed live that small on-device models ignore the latter.
  const targetWords = parseLengthConstraintWords(question);

  // 2. Summary/overview requests: scope to the matched section when the
  //    question names one, otherwise summarize the whole page. Always
  //    multi-source — never grounded to a single segment.
  if (isSummaryRequest(question)) {
    if (heading) {
      const sectionSegments = segmentsBelongToHeading(pageData.segments, heading);
      const answer = await summarizePageSection(heading, sectionSegments, targetWords);
      return { answer, source: null };
    }
    const answer = await summarizePage(pageData, targetWords);
    return { answer, source: null };
  }

  // 3. Outline questions: answer from headings list directly — also always
  //    multi-source (it's the whole outline).
  if (isOutlineQuestion(question) && pageData.headings.length > 0) {
    const lines = pageData.headings
      .filter(h => h.level <= 3)
      .map(h => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`)
      .join('\n');
    return { answer: `The main sections of this page are:\n${lines}`, source: null };
  }

  // 4. Section-targeted retrieval: question names a specific heading
  let segments: Segment[];
  if (heading) {
    segments = segmentsBelongToHeading(pageData.segments, heading);
    if (segments.length === 0) {
      return {
        answer: `I couldn't find readable content for the "${heading.text}" section. It may use a format I can't read yet, like a table or image.`,
        source: null,
      };
    }
  } else {
    // 5. Keyword retrieval with stopword filtering and lead-paragraph fallback
    segments = retrieveByKeyword(question, pageData.segments);
    if (segments.length === 0) {
      return { answer: "I couldn't find relevant content on this page to answer that question.", source: null };
    }
  }

  const contextText = segments.map(s => s.text).join('\n\n');
  const rawAnswer = await chatComplete(
    [
      {
        role: 'system',
        content:
          "Answer the user's question about this web page using only the provided page content. Be concise and direct. If the content doesn't contain the answer, say so honestly."
          + lengthDirective(targetWords),
      },
      {
        role: 'user',
        content: `${question}\n\nPage content:\n${contextText}`,
      },
    ],
    'qa',
    targetWords !== null ? { maxTokens: wordsToMaxTokens(targetWords) } : undefined,
  );

  const answerText = rawAnswer.trim() || "I couldn't find an answer to that question.";

  // Single-source guarantee: only a heading match narrowed to exactly one
  // segment qualifies (see the AnswerResult comment above). This also
  // correctly excludes the keyword-retrieval branch above without a separate
  // check — `heading` is only truthy when the segmentsBelongToHeading branch
  // was taken.
  if (heading && segments.length === 1) {
    return {
      answer: `${answerText}\n\nFrom the "${heading.text}" section.`,
      source: segments[0],
    };
  }

  return { answer: answerText, source: null };
}
