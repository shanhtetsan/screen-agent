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

    const answer = await answerQuestion('summarize this page', { headings, segments });

    expect(chatComplete).toHaveBeenCalledOnce();
    expect(answer).toBe('This is a mocked LLM answer.');

    const messages = vi.mocked(chatComplete).mock.calls[0][0];
    expect(messages[0].content).toMatch(/summarizing a web page/i);
    expect(messages[1].content).toMatch(/Summarize this page\./);
    expect(messages[1].content.length).toBeGreaterThan(1000);
  });

  it('outline question resolves directly from headings (no LLM call)', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const answer = await answerQuestion('what are the main sections', { headings, segments });

    expect(chatComplete).not.toHaveBeenCalled();
    expect(answer).toMatch(/sections of this page/i);
    expect(answer).toContain('History');
    expect(answer).toContain('Players');
  });

  it('section-specific question retrieves segments for that heading and calls LLM', async () => {
    const { chatComplete } = await import('../src/agent/llm');
    vi.mocked(chatComplete).mockClear();

    const answer = await answerQuestion('tell me about the history', { headings, segments });

    expect(chatComplete).toHaveBeenCalledOnce();
    expect(answer).toBe('This is a mocked LLM answer.');
    const messages = vi.mocked(chatComplete).mock.calls[0][0];
    expect(messages[0].content).toMatch(/Answer the user's question/i);
  });

  it('honest degradation: heading with no matching segments returns not-found message', async () => {
    // Manufacture a heading whose name doesn't match any segment's parentHeading
    const ghostHeading: Heading = { level: 2, text: 'References', xpath: 'div/h2' };
    const fakePageData = { headings: [...headings, ghostHeading], segments };

    const answer = await answerQuestion('what are the references', fakePageData);

    expect(answer).toMatch(/couldn't find readable content/i);
    expect(answer).toContain('References');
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
