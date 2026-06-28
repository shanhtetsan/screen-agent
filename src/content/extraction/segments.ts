import type { Heading, Segment } from '../../shared/types';
import { isInsideChrome, getContentRoot, walkAll } from './domTree';
import { getXPath, normalizeText, getCleanText } from './headings';

const SEGMENT_TAGS = new Set(['p', 'li', 'td', 'blockquote', 'dd', 'dt', 'figcaption']);
const HEADING_RE = /^h[1-6]$/;
const MAX_SEGMENTS = 200;

let segmentCacheRoot: Element | null = null;
let segmentCacheUrl: string = '';
let segmentCacheValue: Segment[] = [];

// Exported only for test isolation — resets the module-level cache.
export function _clearSegmentCache(): void {
  segmentCacheRoot = null;
  segmentCacheUrl = '';
  segmentCacheValue = [];
}

function getSegmentRoot(): Element {
  const contentRoot = getContentRoot();
  if (contentRoot.querySelectorAll('p').length > 0) return contentRoot;
  const main = document.querySelector('main') || document.querySelector('[role="main"]');
  if (main && main.querySelectorAll('p').length > 0) return main;
  return contentRoot;
}

export function extractSegments(headings: Heading[]): Segment[] {
  void headings;

  const root = getSegmentRoot();
  const url = location.href;
  if (root === segmentCacheRoot && url === segmentCacheUrl) {
    return segmentCacheValue;
  }

  interface RawSeg { seg: Segment; isProse: boolean; order: number }
  const raw: RawSeg[] = [];
  let currentHeading: { text: string; level: number; xpath: string } | null = null;
  let order = 0;

  // walkAll() recurses into every open shadow root, so segments inside web
  // components are captured in document order alongside light-DOM segments.
  for (const node of walkAll(root)) {
    const tag = node.tagName.toLowerCase();

    if (HEADING_RE.test(tag) && !isInsideChrome(node)) {
      currentHeading = {
        text: getCleanText(node),
        level: parseInt(tag[1], 10),
        xpath: getXPath(node),
      };
    } else if (SEGMENT_TAGS.has(tag) && !isInsideChrome(node)) {
      const text = normalizeText((node as HTMLElement).innerText || node.textContent || '');
      if (text) {
        raw.push({
          seg: {
            tag,
            text,
            xpath: getXPath(node),
            // Snapshot the full heading context (including xpath) at capture time.
            // This must survive any later reordering — do not re-derive after the walk.
            parentHeading: currentHeading ? { ...currentHeading } : null,
          },
          isProse: tag === 'p' || tag === 'blockquote',
          order: order++,
        });
      }
    }
  }

  // Rank: prose first (preserving document order among prose), then the rest
  // (tables, lists) in document order. Then cap.
  const prose = raw.filter(r => r.isProse).sort((a, b) => a.order - b.order);
  const rest  = raw.filter(r => !r.isProse).sort((a, b) => a.order - b.order);
  const ranked = [...prose, ...rest].slice(0, MAX_SEGMENTS);

  // Restore document order for the kept set so reading flows top-to-bottom.
  const segments = ranked.sort((a, b) => a.order - b.order).map(r => r.seg);

  console.log('[ScreenAgent:diag] segments — prose:', prose.length,
              '| other:', rest.length, '| kept:', segments.length);

  segmentCacheRoot = root;
  segmentCacheUrl = url;
  segmentCacheValue = segments;
  return segments;
}