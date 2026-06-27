import { chatComplete } from './llm';
import type { Heading, Segment } from '../shared/types';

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

export async function answerQuestion(
  question: string,
  pageData: { headings: Heading[]; segments: Segment[] },
): Promise<string> {
  // 1. Outline questions: answer from headings list directly
  if (isOutlineQuestion(question) && pageData.headings.length > 0) {
    const lines = pageData.headings
      .filter(h => h.level <= 3)
      .map(h => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`)
      .join('\n');
    return `The main sections of this page are:\n${lines}`;
  }

  // 2. Section-targeted retrieval: question names a specific heading
  const heading = findMatchingHeading(question, pageData.headings);

  let segments: Segment[];
  if (heading) {
    segments = segmentsBelongToHeading(pageData.segments, heading);
    if (segments.length === 0) {
      return `I couldn't find readable content for the "${heading.text}" section. It may use a format I can't read yet, like a table or image.`;
    }
  } else {
    // 3. Keyword retrieval with stopword filtering and lead-paragraph fallback
    segments = retrieveByKeyword(question, pageData.segments);
    if (segments.length === 0) {
      return "I couldn't find relevant content on this page to answer that question.";
    }
  }

  const contextText = segments.map(s => s.text).join('\n\n');
  const answer = await chatComplete([
    {
      role: 'system',
      content:
        "Answer the user's question about this web page using only the provided page content. Be concise and direct. If the content doesn't contain the answer, say so honestly.",
    },
    {
      role: 'user',
      content: `${question}\n\nPage content:\n${contextText}`,
    },
  ]);

  return answer.trim() || "I couldn't find an answer to that question.";
}
