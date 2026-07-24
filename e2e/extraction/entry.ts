// Bundled by build-bundle.ts into an IIFE and injected into real fixture pages
// via page.addScriptTag() during e2e extraction tests. Exposes the real
// extraction module (not a reimplementation) on window so tests exercise
// actual browser CSS cascade/inheritance — the thing jsdom cannot do.
import {
  buildElementMap,
  mapToIndexedElements,
  isSelfLabeled,
  hasSingleWrappedTextSource,
  getElementPriority,
  deduplicateElements,
  filterNoise,
  rankAndCap,
} from '../../src/content/extraction/elements';
import {
  isInteractiveElement,
  isElementVisible,
  isTopElement,
  isInsideChrome,
  walkAll,
} from '../../src/content/extraction/domTree';

declare global {
  interface Window {
    __extraction: typeof extraction;
  }
}

const extraction = {
  buildElementMap,
  mapToIndexedElements,
  isSelfLabeled,
  hasSingleWrappedTextSource,
  getElementPriority,
  deduplicateElements,
  filterNoise,
  rankAndCap,
  isInteractiveElement,
  isElementVisible,
  isTopElement,
  isInsideChrome,
  walkAll: (root: Node): Element[] => Array.from(walkAll(root)),
};

window.__extraction = extraction;
