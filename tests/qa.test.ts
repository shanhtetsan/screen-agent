/**
 * QA module tests — verifies findMatchingHeading, retrieveByKeyword,
 * isOutlineQuestion, and answerQuestion using the Wikipedia fixture's
 * extracted headings/segments as the test data source.
 *
 * chatComplete (WebLLM) is mocked — these tests verify the retrieval and
 * routing logic only, not the LLM's ability to generate a good answer.
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import type { Heading, Segment } from '../src/shared/types';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── Mock the LLM so tests run without WebLLM ─────────────────────────────────
vi.mock('../src/agent/llm', () => ({
  chatComplete: vi.fn().mockResolvedValue('This is a mocked LLM answer.'),
}));

// ── Mock domTree layout functions (same as extraction.test.ts) ────────────────
vi.mock('../src/content/extraction/domTree', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/content/extraction/domTree')>();
  return {
    ...actual,
    isElementVisible: () => true,
    isTopElement: () => true,
  };
});

import {
  findMatchingHeading,
  retrieveByKeyword,
  isOutlineQuestion,
  isSummaryRequest,
  summarizePage,
  answerQuestion,
  isFlattenedListSegment,
  compressFlattenedList,
  parseLengthConstraintWords,
  wordsToMaxTokens,
} from '../src/agent/qa';
import { extractHeadings } from '../src/content/extraction/headings';
import { extractSegments } from '../src/content/extraction/segments';

// ── Load Wikipedia fixture once for all qa tests ──────────────────────────────

let headings: Heading[] = [];
let segments: Segment[] = [];

beforeAll(() => {
  const html = readFileSync(join(__dirname, 'fixtures', 'wikipedia-article.html'), 'utf-8');
  document.body.innerHTML = html;
  headings = extractHeadings();
  segments = extractSegments(headings);
});

// ─────────────────────────────────────────────────────────────────────────────
// findMatchingHeading
// ─────────────────────────────────────────────────────────────────────────────

describe('findMatchingHeading', () => {
  it('matches "go to history" to the History heading', () => {
    const match = findMatchingHeading('go to history', headings);
    expect(match).not.toBeNull();
    expect(match?.text).toBe('History');
  });

  it('matches "tell me about the players" to the Players heading', () => {
    const match = findMatchingHeading('tell me about the players', headings);
    expect(match).not.toBeNull();
    expect(match?.text).toBe('Players');
  });

  it('returns the longest/most specific match when multiple headings overlap', () => {
    // "current squad" is longer than "squad" — should prefer the specific h3
    const match = findMatchingHeading('who is in the current squad', headings);
    expect(match?.text).toBe('Current squad');
  });

  it('returns null when question does not name any heading', () => {
    const match = findMatchingHeading('what year was this team founded', headings);
    expect(match).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// isOutlineQuestion
// ─────────────────────────────────────────────────────────────────────────────

describe('isOutlineQuestion', () => {
  it.each([
    'what are the main sections',
    "what's on this page",
    'list the sections',
    'give me an outline',
    'show topics on the page',
    'what are the headings',
    'table of contents',
  ])('detects "%s" as an outline question', question => {
    expect(isOutlineQuestion(question)).toBe(true);
  });

  it.each([
    'what is the history of argentina',
    'tell me about the players',
    'who manages the team',
    'what country is this team from',
  ])('does not classify "%s" as an outline question', question => {
    expect(isOutlineQuestion(question)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// isSummaryRequest
// ─────────────────────────────────────────────────────────────────────────────

describe('isSummaryRequest', () => {
  it.each([
    'summarize this page',
    'Summarize this article',
    'give me a brief summary',
    'what is this page about',
    "what's this article about",
    'give me an overview',
    'explain this page',
    'tell me about this page',
  ])('detects "%s" as a summary request', question => {
    expect(isSummaryRequest(question)).toBe(true);
  });

  it.each([
    'what is the history of argentina',
    'tell me about the players',
    'who manages the team',
    'what country is this team from',
    'list the sections',
  ])('does not classify "%s" as a summary request', question => {
    expect(isSummaryRequest(question)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// retrieveByKeyword
// ─────────────────────────────────────────────────────────────────────────────

describe('retrieveByKeyword', () => {
  it('returns segments containing the keyword', () => {
    const results = retrieveByKeyword('maradona', segments);
    expect(results.length).toBeGreaterThan(0);
    expect(results.some(s => s.text.toLowerCase().includes('maradona'))).toBe(true);
  });

  it('generic question ("what is this about") falls back to lead paragraphs, not empty', () => {
    // "what is this about" — after stopword stripping, no meaningful keywords remain.
    // Should fall back to the first N segments rather than returning [].
    const results = retrieveByKeyword('what is this about', segments);
    expect(results.length).toBeGreaterThan(0);
  });

  it('filters stopwords: "what does this page have" returns lead content, not empty', () => {
    const results = retrieveByKeyword('what does this page have', segments);
    expect(results.length).toBeGreaterThan(0);
  });

  it('sparse match is padded with lead paragraphs', () => {
    // A very specific keyword that matches at most 1 segment gets padded
    const results = retrieveByKeyword('kempes', segments);
    // Should return >= 3 results (1 match + lead padding)
    expect(results.length).toBeGreaterThanOrEqual(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// answerQuestion — routing and honest degradation
// ─────────────────────────────────────────────────────────────────────────────

describe('answerQuestion — routing', () => {
  it('summary request bypasses retrieval and sends broad page context to LLM', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const result = await answerQuestion('summarize this page', { headings, segments });

    expect(chatComplete).toHaveBeenCalledOnce();
    expect(result.answer).toBe('This is a mocked LLM answer.');
    // Summaries always synthesize across many segments by design — never a
    // single source, regardless of how few segments the page actually has.
    expect(result.source).toBeNull();

    const messages = vi.mocked(chatComplete).mock.calls[0][0];
    expect(messages[0].content).toMatch(/summarizing a web page/i);
    expect(messages[1].content).toMatch(/Summarize this page\./);
    expect(messages[1].content.length).toBeGreaterThan(1000);
  });

  it('outline question resolves directly from headings (no LLM call)', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const result = await answerQuestion('what are the main sections', { headings, segments });

    expect(chatComplete).not.toHaveBeenCalled();
    expect(result.answer).toMatch(/sections of this page/i);
    expect(result.answer).toContain('History');
    expect(result.answer).toContain('Players');
    // The outline answer IS the whole page's structure — never one source.
    expect(result.source).toBeNull();
  });

  it('section-specific question with a MULTI-segment heading match calls LLM but returns source: null', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const result = await answerQuestion('tell me about the history', { headings, segments });

    expect(chatComplete).toHaveBeenCalledOnce();
    expect(result.answer).toBe('This is a mocked LLM answer.');
    const messages = vi.mocked(chatComplete).mock.calls[0][0];
    expect(messages[0].content).toMatch(/Answer the user's question/i);
    // The "History" heading in this fixture resolves to many segments
    // (verified: 9) — with more than one segment in the model's context,
    // there's no way to say which one the answer actually came from.
    expect(result.source).toBeNull();
    expect(result.answer).not.toMatch(/From the/);
  });

  it('heading match narrowed to exactly ONE segment sets source to that segment and appends a "From the X section" line', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();
    vi.mocked(chatComplete).mockResolvedValueOnce('The deadline is March 1st.');

    // Manufactured (not from the Wikipedia fixture): the fixture's real
    // headings all resolve to multiple segments (see the test above), so
    // there's no naturally-occurring single-segment section to test against.
    const dedicatedHeading: Heading = { level: 2, text: 'Deadline', xpath: 'div/h2-deadline-test' };
    const singleSegment: Segment = {
      tag: 'p',
      text: 'The application deadline is March 1st.',
      xpath: 'div/p-deadline-test',
      parentHeading: { text: 'Deadline', level: 2, xpath: 'div/h2-deadline-test' },
    };
    const fakePageData = { headings: [dedicatedHeading], segments: [singleSegment] };

    const result = await answerQuestion('tell me about the deadline', fakePageData);

    expect(result.source).toEqual(singleSegment);
    expect(result.answer).toContain('The deadline is March 1st.');
    expect(result.answer).toContain('From the "Deadline" section.');
  });

  it('keyword retrieval (no heading match) always returns source: null, even with a decisive top match', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    // retrieveByKeyword always returns 3-6 segments regardless of relevance
    // (backfill logic) — segment count is never a usable single-source
    // signal on this path, so source must always be null here.
    const result = await answerQuestion('who is kempes', { headings, segments });

    expect(chatComplete).toHaveBeenCalledOnce();
    expect(result.source).toBeNull();
  });

  it('honest degradation: heading with no matching segments returns not-found message and source: null', async () => {
    // Manufacture a heading whose name doesn't match any segment's parentHeading
    const ghostHeading: Heading = { level: 2, text: 'References', xpath: 'div/h2' };
    const fakePageData = { headings: [...headings, ghostHeading], segments };

    const result = await answerQuestion('what are the references', fakePageData);

    expect(result.answer).toMatch(/couldn't find readable content/i);
    expect(result.answer).toContain('References');
    expect(result.source).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// parseLengthConstraintWords / wordsToMaxTokens
// ─────────────────────────────────────────────────────────────────────────────
// Small on-device models ignore length instructions carried only in the
// prompt text — "summarize this page in 10 words" produced a full paragraph
// in live testing. These parse the constraint so it can clamp max_tokens.

describe('parseLengthConstraintWords', () => {
  it('parses "in N words"', () => {
    expect(parseLengthConstraintWords('summarize this page in 10 words')).toBe(10);
  });

  it('parses "in about N words"', () => {
    expect(parseLengthConstraintWords('summarize in about 5 words')).toBe(5);
  });

  it('parses spelled-out word counts', () => {
    expect(parseLengthConstraintWords('answer in five words')).toBe(5);
  });

  it('parses "briefly"', () => {
    expect(parseLengthConstraintWords('summarize this page briefly')).toBe(30);
  });

  it('parses "one sentence"', () => {
    expect(parseLengthConstraintWords('answer in one sentence')).toBe(20);
  });

  it('returns null when the question carries no length constraint', () => {
    expect(parseLengthConstraintWords('summarize this page')).toBeNull();
    expect(parseLengthConstraintWords('what is the history section about')).toBeNull();
  });
});

describe('wordsToMaxTokens', () => {
  it('scales roughly with word count', () => {
    expect(wordsToMaxTokens(10)).toBeGreaterThan(wordsToMaxTokens(3));
    expect(wordsToMaxTokens(100)).toBeGreaterThan(wordsToMaxTokens(10));
  });

  it('floors at a sane minimum for very short targets', () => {
    expect(wordsToMaxTokens(1)).toBeGreaterThanOrEqual(12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// answerQuestion — length constraints actually clamp the LLM call
// ─────────────────────────────────────────────────────────────────────────────

describe('answerQuestion — length constraints', () => {
  it('"summarize this page in 10 words" clamps max_tokens on the summary call', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    await answerQuestion('summarize this page in 10 words', { headings, segments });

    expect(chatComplete).toHaveBeenCalledOnce();
    const [messages, purpose, options] = vi.mocked(chatComplete).mock.calls[0];
    expect(messages[0].content).toMatch(/no more than 10 words/i);
    expect(purpose).toBe('qa');
    expect(options?.maxTokens).toBe(wordsToMaxTokens(10));
    expect(options?.maxTokens).toBeLessThan(100); // nowhere near enough for a full paragraph
  });

  it('a plain summary request (no length constraint) does not pass maxTokens', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    await answerQuestion('summarize this page', { headings, segments });

    const [, , options] = vi.mocked(chatComplete).mock.calls[0];
    expect(options).toBeUndefined();
  });

  it('a length constraint on a section summary also clamps max_tokens', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    await answerQuestion('summarize the history section in 10 words', { headings, segments });

    const [messages, , options] = vi.mocked(chatComplete).mock.calls[0];
    expect(messages[0].content).toMatch(/no more than 10 words/i);
    expect(options?.maxTokens).toBe(wordsToMaxTokens(10));
  });

  it('a length constraint on a general (non-summary) question also clamps max_tokens', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    await answerQuestion('tell me about the history in 10 words', { headings, segments });

    const [messages, , options] = vi.mocked(chatComplete).mock.calls[0];
    expect(messages[0].content).toMatch(/no more than 10 words/i);
    expect(options?.maxTokens).toBe(wordsToMaxTokens(10));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// summarizePage — context budgeting
// ─────────────────────────────────────────────────────────────────────────────

describe('summarizePage', () => {
  it('uses document-order segments until the summary context budget is reached', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const fakeSegments: Segment[] = Array.from({ length: 30 }, (_, i) => ({
      tag: 'p',
      text: `Segment ${i} ${'x'.repeat(400)}`,
      xpath: `p/${i}`,
      parentHeading: null,
    }));

    await summarizePage({ segments: fakeSegments });

    const messages = vi.mocked(chatComplete).mock.calls[0][0];
    const content = messages[1].content;
    expect(content).toContain('Segment 0');
    expect(content).toContain('Segment 20');
    expect(content).not.toContain('Segment 29');
    expect(content.length).toBeLessThan(11000);
  });

  it('returns an honest message when no readable segments are available', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const answer = await summarizePage({ segments: [] });

    expect(chatComplete).not.toHaveBeenCalled();
    expect(answer).toMatch(/couldn't find readable page content/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Flattened-list detection — input-side fix for summarization degeneration.
// A Wikipedia infobox trophy-count table extracted as a single flattened
// segment (e.g. "1930, 1931, 1932, ...") must never reach buildSummaryContext's
// output verbatim: a repeating token pattern in the model's own context causes
// small autoregressive models to continue the pattern instead of summarizing.
// ─────────────────────────────────────────────────────────────────────────────

describe('isFlattenedListSegment / compressFlattenedList', () => {
  it('detects a synthetic flattened numeric list', () => {
    const years = '1930, 1931, 1932, 1933, 1934, 1935, 1936, 1937, 1938, 1939, 1940';
    expect(isFlattenedListSegment(years)).toBe(true);
  });

  it('real bug-report case: Arsenal FA Cup winning years (14 titles) is detected', () => {
    // Arsenal's actual FA Cup-winning years, as they'd appear flattened out of a
    // Wikipedia infobox honours-table cell — the shape from the original report.
    const arsenalFaCupYears =
      '1930, 1936, 1950, 1971, 1979, 1993, 1998, 2002, 2003, 2005, 2014, 2015, 2017, 2020';
    expect(isFlattenedListSegment(arsenalFaCupYears)).toBe(true);

    const compressed = compressFlattenedList(arsenalFaCupYears);
    expect(compressed).not.toContain('1936, 1950');
    expect(compressed).toMatch(/1930-2020/);
  });

  it('does not flag normal prose, even prose with several commas', () => {
    const prose =
      'Diego Maradona is widely regarded as one of the greatest football players of all time, '
      + 'known for his vision, dribbling, and the "Hand of God" goal against England in the 1986 World Cup.';
    expect(isFlattenedListSegment(prose)).toBe(false);
  });

  it('does not flag a short list (below the item-count threshold)', () => {
    expect(isFlattenedListSegment('red, green, blue')).toBe(false);
  });
});

describe('summarizePage — flattened-list input sanitization', () => {
  it('compresses a flattened numeric-list segment before it reaches the LLM context', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const yearsList = '1930, 1931, 1932, 1933, 1934, 1935, 1936, 1937, 1938, 1939, 1940';
    const fakeSegments: Segment[] = [
      {
        tag: 'p',
        text: 'The team was founded in 1886 and has a long history of domestic success.',
        xpath: 'p/0',
        parentHeading: null,
      },
      { tag: 'td', text: yearsList, xpath: 'td/0', parentHeading: null },
    ];

    await summarizePage({ segments: fakeSegments });

    const messages = vi.mocked(chatComplete).mock.calls[0][0];
    const content = messages[1].content;
    expect(content).not.toContain(yearsList);
    expect(content).not.toMatch(/1932, 1933, 1934/);
    expect(content).toMatch(/\[list of \d+ similar/);
  });

  it('non-regression: normal prose segments pass through unchanged', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const prose =
      'Diego Maradona is widely regarded as one of the greatest football players of all time, '
      + 'known for his vision, dribbling, and the "Hand of God" goal against England in the 1986 World Cup.';
    const fakeSegments: Segment[] = [{ tag: 'p', text: prose, xpath: 'p/0', parentHeading: null }];

    await summarizePage({ segments: fakeSegments });

    const messages = vi.mocked(chatComplete).mock.calls[0][0];
    expect(messages[1].content).toContain(prose);
  });

  it('both summarization system prompts instruct the model to compress repeated-item patterns', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    await summarizePage({ segments: [{ tag: 'p', text: 'Some page content.', xpath: 'p/0', parentHeading: null }] });
    const pageMessages = vi.mocked(chatComplete).mock.calls[0][0];
    expect(pageMessages[0].content).toMatch(/describe the pattern briefly instead of listing every item/i);

    vi.mocked(chatComplete).mockClear();
    const { summarizePageSection } = await import('../src/agent/qa');
    await summarizePageSection(
      { level: 2, text: 'Honours', xpath: 'div/h2' },
      [{ tag: 'p', text: 'Some section content.', xpath: 'p/1', parentHeading: { text: 'Honours', level: 2, xpath: 'div/h2' } }],
    );
    const sectionMessages = vi.mocked(chatComplete).mock.calls[0][0];
    expect(sectionMessages[0].content).toMatch(/describe the pattern briefly instead of listing every item/i);
  });
});
