const CHROME_SELECTOR = [
  // Semantic chrome
  'nav', '[role="navigation"]',
  'aside', '[role="complementary"]',
  'footer', '[role="contentinfo"]',
  // Wikipedia / MediaWiki chrome
  '#toc', '.vector-toc',          // table of contents
  '.mw-portlet',                  // sidebar portlets (What links here, Tools, etc.)
  '.navbox', '.navtable',         // navigation boxes at article foot
  '.sidebar',
  '.catlinks',                    // categories section at bottom of article
  '.printfooter',                 // "Retrieved from ..." line
  '.mw-indicators',               // page-corner indicators
  '.mw-editsection',              // [edit] links inside headings
  '.mw-jump-link',                // "Jump to content" skip links
  '.mw-cite-backlink',            // cite backlinks
  '#p-lang-btn',                  // language button
].join(', ');

export function isInsideChrome(el: Element): boolean {
  return el.closest(CHROME_SELECTOR) !== null;
}

export function isElementVisible(el: Element): boolean {
  const htmlEl = el as HTMLElement;
  if (htmlEl.offsetWidth === 0 || htmlEl.offsetHeight === 0) return false;
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden') return false;
  if (style.display === 'none') return false;
  return true;
}

export function isTopElement(el: Element): boolean {
  // Cannot pierce shadow DOM from document.elementFromPoint — assume top
  if (el.getRootNode() !== document) return true;

  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  const checkPoint = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    return top !== null && el.contains(top);
  };

  return (
    checkPoint(cx, cy) ||
    checkPoint(rect.left + 1, rect.top + 1) ||
    checkPoint(rect.right - 1, rect.bottom - 1)
  );
}

const INTERACTIVE_TAGS = new Set([
  'a', 'button', 'input', 'select', 'textarea', 'details', 'summary', 'label',
]);

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'menuitem', 'menuitemradio', 'menuitemcheckbox',
  'radio', 'checkbox', 'tab', 'switch', 'combobox', 'searchbox',
  'textbox', 'listbox', 'option',
]);

export function isInteractiveElement(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return false;

  const tag = el.tagName.toLowerCase();
  const style = getComputedStyle(el);

  // 1. cursor: pointer — covers ~90% of interactive elements
  if (tag !== 'html' && tag !== 'body' && style.cursor === 'pointer') return true;

  // 2. Tag membership — verify not disabled
  if (INTERACTIVE_TAGS.has(tag)) {
    const inp = el as HTMLInputElement; // as-cast for DOM property access
    if (inp.disabled) return false;
    if (inp.readOnly && tag === 'input') return false;
    if ((el as HTMLElement).inert) return false;
    if (style.cursor === 'not-allowed') return false;
    return true;
  }

  // 3. ARIA role
  const role = el.getAttribute('role');
  if (role && INTERACTIVE_ROLES.has(role)) return true;

  // 4. contenteditable
  if (el.getAttribute('contenteditable') === 'true' || (el as HTMLElement).isContentEditable) {
    return true;
  }

  // 5. onclick attribute or property
  if (el.hasAttribute('onclick')) return true;
  if (typeof (el as HTMLElement & { onclick?: unknown }).onclick === 'function') return true;

  return false;
}

// Universal shadow-piercing walk — matches the walkAll() pattern from page-agent
// and the old content.js. Yields every element reachable from `root`, recursing
// into every OPEN shadow root encountered. Used by all three extraction passes so
// they all benefit from shadow DOM piercing without duplicating the traversal.
export function* walkAll(root: Node): Generator<Element> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode() as Element | null;
  while (node) {
    yield node;
    if (node.shadowRoot) yield* walkAll(node.shadowRoot);
    node = walker.nextNode() as Element | null;
  }
}

export function getContentRoot(): Element {
  const selectors = [
    // div.mw-parser-output is the clean article body on Wikipedia/MediaWiki.
    // Must come before #mw-content-text and main, which include catlinks/printfooter.
    'div.mw-parser-output',
    'main',
    '[role="main"]',
    '#mw-content-text',
    '#bodyContent',
    'article',
    '.content',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) return el;
  }
  return document.body;
}
