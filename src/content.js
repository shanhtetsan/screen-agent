// content.js — injected into every page
// Extracts page structure: headings, landmarks, links, visible text segments

(function () {
  // Prevent double-injection
  if (window.__screenAgentInjected) return;
  window.__screenAgentInjected = true;

  /**
   * Extract a structured page representation from the DOM.
   * Returns: { title, url, gistText, headings, landmarks, links, segments }
   */
  function extractPageStructure() {
    const doc = document;

    // --- Headings ---
    const headingEls = doc.querySelectorAll('h1,h2,h3,h4,h5,h6');
    const headings = Array.from(headingEls).map((el) => ({
      level: parseInt(el.tagName[1]),
      text: el.innerText.trim(),
      id: el.id || null,
      xpath: getXPath(el),
    })).filter(h => h.text.length > 0);

    // --- ARIA / HTML5 landmarks ---
    const landmarkSelectors = [
      '[role="main"]', 'main',
      '[role="navigation"]', 'nav',
      '[role="banner"]', 'header',
      '[role="contentinfo"]', 'footer',
      '[role="search"]', '[role="form"]', 'form',
      '[role="complementary"]', 'aside',
    ];
    const seenLandmarks = new Set();
    const landmarks = [];
    landmarkSelectors.forEach(sel => {
      doc.querySelectorAll(sel).forEach(el => {
        if (seenLandmarks.has(el)) return;
        seenLandmarks.add(el);
        const label = el.getAttribute('aria-label')
          || el.getAttribute('aria-labelledby')
          || el.getAttribute('role')
          || el.tagName.toLowerCase();
        landmarks.push({ role: el.getAttribute('role') || el.tagName.toLowerCase(), label, xpath: getXPath(el) });
      });
    });

    // --- Links (top N meaningful ones) ---
    const linkEls = doc.querySelectorAll('a[href]');
    const links = Array.from(linkEls)
      .map(el => ({
        text: (el.getAttribute('aria-label') || el.innerText || '').trim(),
        href: el.href,
        xpath: getXPath(el),
      }))
      // .filter(l => l.text.length > 1 && !l.href.startsWith('javascript') && !l.href.startsWith('#'))
      .filter(l => {
        if(l.text.length <= 1) return false;
        try{
          const u = new URL(l.href);
          // only allow standard web URLs - blocks js:, data:, blob:, etc.
          return u.protocol === "http:" || u.protocol === "https:";

        } catch {
          return false;
        }
      }
    )
      .slice(0, 40);

    // --- Text segments for LLM context ---
    // Pull text from meaningful containers, skip boilerplate
    const skipTags = new Set(['SCRIPT','STYLE','NOSCRIPT','SVG','IFRAME','OBJECT','HEAD','META','LINK']);
    const segments = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_ELEMENT,
      {
        acceptNode(node) {
          if (skipTags.has(node.tagName)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );

    const meaningfulTags = new Set(['P','LI','TD','TH','BLOCKQUOTE','FIGCAPTION','DT','DD','ARTICLE','SECTION']);
    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (meaningfulTags.has(el.tagName)) {
        const text = el.innerText?.trim();
        if (text && text.length > 40) {
          segments.push({ tag: el.tagName.toLowerCase(), text: text.slice(0, 600), xpath: getXPath(el) });
        }
      }
    }

    // --- Gist text: first ~1500 chars of main content ---
    const mainEl = doc.querySelector('main,[role="main"],article') || doc.body;
    const gistText = (mainEl.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 2000);

   const deduped = segments.filter((s, i) =>
  !segments.some((other, j) => j !== i && other.text.includes(s.text))
);

return {
  title: doc.title,
  url: location.href,
  gistText,
  headings,
  landmarks,
  links,
  segments: deduped,
};
  }

  /** Scroll to the element identified by xpath */
  function scrollToXPath(xpath) {
    try {
      const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
      const el = result.singleNodeValue;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.setAttribute('tabindex', '-1');
        // brief highlight
        const prev = el.style.outline;
        el.style.outline = '3px solid #7c6af7';
        setTimeout(() => { el.style.outline = prev; }, 1800);
        return true;
      }
      console.warn('[ScreenAgent] No element matched xpath:', xpath);
    } catch (e) {
      console.error('[ScreenAgent] scrollToXPath error:', e, '\nxpath:', xpath);
    }
    return false;
  }

  /** Simple xpath generator (id-shortcut or positional) */
  function idXPath(id) {
    return `//*[@id = '${id.replace(/'/g, "\\'")}']`;
  }

  function getXPath(el) {
    // 1. Element itself has an id
    if (el.id) return idXPath(el.id);

    // 2. A descendant has an id (e.g. Wikipedia: <h2><span id="History">)
    const idChild = el.querySelector('[id]');
    if (idChild) return idXPath(idChild.id);

    // 3. Positional path — anchor at the nearest ancestor with an id
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === Node.ELEMENT_NODE) {
      let index = 1;
      let sib = cur.previousSibling;
      while (sib) {
        if (sib.nodeType === Node.ELEMENT_NODE && sib.tagName === cur.tagName) index++;
        sib = sib.previousSibling;
      }
      parts.unshift(`${cur.tagName.toLowerCase()}[${index}]`);
      if (cur.parentNode?.id) {
        // anchor at the parent with an id — much more stable than a full absolute path
        parts.unshift(`//*[@id = '${cur.parentNode.id.replace(/'/g, "\\'")}']`);
        return parts.join('/');
      }
      cur = cur.parentNode;
    }
    return '/' + parts.join('/');
  }

  // --- Message listener ---
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'EXTRACT_PAGE') {
      sendResponse({ ok: true, data: extractPageStructure() });
    } else if (msg.type === 'SCROLL_TO_XPATH') {
      const ok = scrollToXPath(msg.xpath);
      sendResponse({ ok });
    } else if (msg.type === 'PING') {
      sendResponse({ ok: true });
    }
    return true; // keep channel open for async
  });
})();
