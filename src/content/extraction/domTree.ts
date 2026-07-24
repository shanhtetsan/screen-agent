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

// Per CLAUDE.md: "only elements within viewport + 100px expansion get
// indexed." A just-below-the-fold nav/menu is still worth surfacing since a
// 300ms-settled extraction happens after every scroll step.
const VIEWPORT_BUFFER_PX = 100;

export function isTopElement(el: Element): boolean {
  // Cannot pierce shadow DOM from document.elementFromPoint — assume top
  if (el.getRootNode() !== document) return true;

  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;

  const inExpandedViewport =
    rect.bottom >= -VIEWPORT_BUFFER_PX &&
    rect.top <= window.innerHeight + VIEWPORT_BUFFER_PX &&
    rect.right >= -VIEWPORT_BUFFER_PX &&
    rect.left <= window.innerWidth + VIEWPORT_BUFFER_PX;
  if (!inExpandedViewport) return false;

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  const checkPoint = (x: number, y: number): boolean => {
    // document.elementFromPoint can only hit-test coordinates actually
    // painted in the current viewport — it always returns null outside that,
    // buffer or not. A point in the +100px buffer zone is by definition not
    // currently rendered, so nothing on screen can be occluding it; treat it
    // as unoccluded rather than failing it out for a reason that doesn't apply.
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return true;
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

const SVG_NS = 'http://www.w3.org/2000/svg';

// Walks up the ancestor chain, crossing shadow-root boundaries via `.host` —
// icon web components (e.g. Brightspace's <d2l-icon>) commonly render their
// <svg> inside an open shadow root, where plain `.parentElement` dead-ends at
// the top of the shadow tree instead of reaching the enclosing light-DOM
// button/link.
function getEffectiveParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

// True if a real, independently-interactive (non-SVG) control already
// encloses `el` — a button, link, or role="button"-style element. Used to
// decide whether an <svg> icon represents its own affordance or is just
// decorating one that already exists. Deliberately checks only explicit
// signals (tag/role/contenteditable/onclick), not cursor:pointer, to avoid
// circularity.
function hasEnclosingInteractiveControl(el: Element): boolean {
  for (let anc = getEffectiveParent(el); anc; anc = getEffectiveParent(anc)) {
    if (anc.namespaceURI === SVG_NS) continue; // keep climbing past svg wrappers
    const tag = anc.tagName.toLowerCase();
    if (INTERACTIVE_TAGS.has(tag)) return true;
    const role = anc.getAttribute('role');
    if (role && INTERACTIVE_ROLES.has(role)) return true;
    if (anc.getAttribute('contenteditable') === 'true') return true;
    if (anc.hasAttribute('onclick')) return true;
  }
  return false;
}

export function isInteractiveElement(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return false;
  // aria-hidden on an ancestor (e.g. a decorative icon <svg aria-hidden="true">)
  // hides the whole subtree from assistive tech, even when a descendant
  // (its <path> children) doesn't repeat the attribute itself.
  if (el.closest('[aria-hidden="true"]') !== null) return false;

  const tag = el.tagName.toLowerCase();
  const style = getComputedStyle(el);

  // 1. cursor: pointer — covers ~90% of interactive elements
  if (tag !== 'html' && tag !== 'body' && style.cursor === 'pointer') {
    // `cursor` is CSS-inherited, so an icon <svg> — and every internal shape
    // inside it (path/g/circle/rect/polygon/...) — inherits cursor:pointer
    // from its enclosing control. Indexing all of that as separate,
    // label-less clickable targets is pure noise competing for the element
    // cap; the real control (or the <svg> itself, if there is no wrapping
    // control) already represents the affordance.
    //   - Internal shapes never qualify on their own — the enclosing <svg>
    //     (or further-enclosing button/link) already speaks for them.
    //   - The <svg> root only qualifies via cursor:pointer when nothing
    //     above it is already a real interactive control — i.e. it's a
    //     genuinely standalone clickable icon with no wrapping button/link.
    const isSvgInternal = el.namespaceURI === SVG_NS && tag !== 'svg';
    const isRedundantSvgRoot = tag === 'svg' && hasEnclosingInteractiveControl(el);
    if (!isSvgInternal && !isRedundantSvgRoot) return true;
  }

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
