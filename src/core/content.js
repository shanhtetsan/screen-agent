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


    // --- Links & structured extras ---
    const mainContentLinks = extractMainContentLinks();
    const forms = extractForms();
    const contactInfo = extractContactInfo();
    const keyActionLinks = extractKeyActionLinks();
    const links = mainContentLinks; // kept for backwards compat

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
  forms,
  contactInfo,
  keyActionLinks,
  mainContentLinks,
  segments: deduped,
};
  }

  function extractMainContentLinks() {
    const GENERIC = new Set(['here','click','link','more','read more','log in','login']);
    const EXCLUDED = 'nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';
    const contentRoot = document.querySelector('main, article, [role="main"]');
    let linkEls;
    if (contentRoot) {
      linkEls = Array.from(contentRoot.querySelectorAll('a[href]'));
    } else {
      const chromeEls = new Set(Array.from(document.querySelectorAll(EXCLUDED)));
      linkEls = Array.from(document.querySelectorAll('a[href]')).filter(el =>
        !Array.from(chromeEls).some(c => c.contains(el))
      );
    }
    const seenHrefs = new Set();
    return linkEls
      .map(el => ({
        text: (el.getAttribute('aria-label') || el.innerText || '').trim(),
        href: el.href,
        xpath: getXPath(el),
      }))
      .filter(l => {
        if (l.text.length <= 1) return false;
        if (GENERIC.has(l.text.toLowerCase())) return false;
        try { const u = new URL(l.href); if (u.protocol !== 'http:' && u.protocol !== 'https:') return false; }
        catch { if (!l.href.startsWith('/')) return false; }
        if (seenHrefs.has(l.href)) return false;
        seenHrefs.add(l.href);
        return true;
      })
      .slice(0, 40);
  }

  function extractForms() {
    const JUNK_NAMES = new Set(['sl','tl','gtrans','vote','query','hl','ie','oe','prev','f','source','client']);
    return Array.from(document.querySelectorAll('form')).filter(form => {
      // Skip search-role forms
      if (form.getAttribute('role') === 'search' || form.closest('[role="search"]')) return false;
      // Skip forms inside header or nav
      if (form.closest('header, nav')) return false;
      // Collect visible inputs
      const visibleInputs = Array.from(form.querySelectorAll('input:not([type="hidden"]), select, textarea'));
      // Skip forms with no visible inputs
      if (visibleInputs.length === 0) return false;
      // Skip forms where all visible inputs are junk (name/id matches junk list)
      const junkCount = visibleInputs.filter(i => JUNK_NAMES.has(i.name) || JUNK_NAMES.has(i.id)).length;
      if (junkCount > visibleInputs.length / 2) return false;
      return true;
    }).map(form => {
      let purpose = form.getAttribute('aria-label')
        || (form.getAttribute('aria-labelledby') && document.getElementById(form.getAttribute('aria-labelledby'))?.innerText?.trim())
        || null;
      if (!purpose) {
        const formRect = form.getBoundingClientRect();
        const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'));
        for (const h of [...headings].reverse()) {
          const r = h.getBoundingClientRect();
          if (r.bottom <= formRect.top && formRect.top - r.bottom <= 200) {
            purpose = h.innerText.trim();
            break;
          }
        }
      }
      if (!purpose) purpose = form.id || 'Form';

      const fields = Array.from(form.querySelectorAll('input:not([type="hidden"]), select, textarea')).map(input => {
        const id = input.id;
        let label = null;
        if (id) label = document.querySelector(`label[for="${id}"]`)?.innerText?.trim();
        if (!label) label = input.getAttribute('aria-label')?.trim();
        if (!label) {
          const labelledBy = input.getAttribute('aria-labelledby');
          if (labelledBy) label = document.getElementById(labelledBy)?.innerText?.trim();
        }
        if (!label) label = input.getAttribute('placeholder')?.trim() || input.name || '';
        return { label, type: input.type || input.tagName.toLowerCase() };
      });

      const submitEl = form.querySelector('button[type="submit"], input[type="submit"]');
      const submitText = submitEl ? (submitEl.innerText || submitEl.value || 'Submit').trim() : null;
      return { purpose, fields, submitText };
    });
  }

  function extractContactInfo() {
    const text = document.body.innerText || '';
    const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
    const phoneRe = /(\+?1?\s?)?(\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/g;
    const emails = [...new Set(text.match(emailRe) || [])];
    const phones = [...new Set((text.match(phoneRe) || []).map(p => p.trim()).filter(p => p.length >= 10))];
    return { emails, phones };
  }

  function extractKeyActionLinks() {
    const ACTION_WORDS = ['apply','download','submit','register','sign up','login','log in','book','schedule','buy','enroll','contact','get started','learn more','request','donate','subscribe','join','start'];
    const EXCLUDED = 'nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';
    const seenHrefs = new Set();
    return Array.from(document.querySelectorAll('a[href]'))
      .filter(el => !el.closest(EXCLUDED))
      .map(el => ({
        text: (el.getAttribute('aria-label') || el.innerText || '').trim(),
        href: el.href,
        xpath: getXPath(el),
      }))
      .filter(l => {
        if (!l.text) return false;
        const lower = l.text.toLowerCase();
        if (!ACTION_WORDS.some(w => lower.includes(w))) return false;
        try { const u = new URL(l.href); if (u.protocol !== 'http:' && u.protocol !== 'https:') return false; }
        catch { if (!l.href.startsWith('/')) return false; }
        if (seenHrefs.has(l.href)) return false;
        seenHrefs.add(l.href);
        return true;
      })
      .slice(0, 20);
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
