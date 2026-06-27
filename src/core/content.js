// content.js — injected into every page
// Extracts page structure: headings, landmarks, links, visible text segments

(function () {
  // Prevent double-injection
  if (window.__screenAgentInjected) return;
  window.__screenAgentInjected = true;

  function canUseRuntime() {
    return typeof chrome !== 'undefined' &&
      !!chrome.runtime &&
      typeof chrome.runtime.sendMessage === 'function' &&
      !!chrome.runtime.id;
  }

  function safeRuntimeSendMessage(message, cb) {
    if (!canUseRuntime()) {
      if (typeof cb === 'function') cb();
      return;
    }
    try {
      if (typeof cb === 'function') {
        chrome.runtime.sendMessage(message, () => {
          if (typeof cb === 'function') cb();
        });
      } else {
        chrome.runtime.sendMessage(message);
      }
    } catch {
      // Extension context can be invalidated on reload; ignore silently.
    }
  }

  function normalizeText(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .replace(/\u00a0/g, ' ')
      .trim();
  }

  /** Mirrors interactive extraction logic — used for post-click cheap state patch (no full re-extract). */
  function readToggleState(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
    const pressed = (el.getAttribute('aria-pressed') || '').toLowerCase();
    if (pressed === 'true') return 'on';
    if (pressed === 'false') return 'off';
    const checked = (el.getAttribute('aria-checked') || '').toLowerCase();
    if (checked === 'true') return 'checked';
    if (checked === 'false') return 'unchecked';
    if (el.tagName.toLowerCase() === 'input' && el.type === 'checkbox') {
      return el.checked ? 'checked' : 'unchecked';
    }
    return null;
  }

  /**
   * Best-effort “which color theme is rendered right now?” from attributes/class on
   * nearest layout roots. SPAs vary a lot — we keep this conservative so we rarely guess wrong.
   */
  function inferSurfaceColorSchemeNear(originEl) {
    const touched = [];
    let n = originEl;
    for (let depth = 0; depth < 14 && n; depth++) {
      touched.push(n);
      const rn = n.getRootNode?.();
      if (rn instanceof ShadowRoot && rn.host) n = rn.host;
      else n = n.parentElement;
    }
    for (const anchor of [
      document.documentElement,
      document.body,
      document.querySelector('[data-theme]'),
      document.getElementById('root'),
    ]) {
      if (anchor) touched.push(anchor);
    }

    const readScheme = node => {
      if (!(node instanceof Element)) return null;
      const dt = (
        node.getAttribute('data-theme') ||
        node.getAttribute('data-bs-theme') ||
        ''
      ).toLowerCase();
      if (dt === 'dark' || dt === 'dim' || dt === 'night') return 'dark';
      if (dt === 'light' || dt === 'day') return 'light';

      const cm = (node.getAttribute('data-color-mode') || '').toLowerCase();
      if (cm === 'dark' || cm === 'night') return 'dark';
      if (cm === 'light' || cm === 'day') return 'light';

      const cls = (node.className || '').toString().toLowerCase();
      if (/\btheme-dark\b|\bdark-theme\b|\bvp-dark\b|\bscheme-dark\b/.test(cls)) return 'dark';
      if (/\btheme-light\b|\blight-theme\b|\bvp-light\b|\bscheme-light\b/.test(cls)) return 'light';

      if (node.classList.contains('dark')) return 'dark';
      return null;
    };

    for (const node of touched) {
      const s = readScheme(node);
      if (s) return s;
    }

    try {
      const v = (
        localStorage.getItem('theme') ||
        localStorage.getItem('color-theme') ||
        localStorage.getItem('vitepress-theme-appearance') ||
        ''
      ).toLowerCase();
      if (['dark', 'dim', 'night'].includes(v)) return 'dark';
      if (['light', 'day'].includes(v)) return 'light';
    } catch (_) { /* storage blocked */ }

    return null;
  }

  /**
   * Many sites expose a static “switch to light mode” name on the lone theme control even while
   * the page already renders light — users read that as “I am in dark” and hunt for dark mode.
   * When attributes say we are already light/dark but the verb names the opposite, flip wording.
   * Also hides raw aria-checked blobs like “(unchecked)” on theme knobs where they mislead.
   */
  function reconcileThemeInteractiveDisplay(accessibleText, el) {
    const raw = normalizeText(accessibleText || '');
    if (!raw || !(el instanceof Element)) {
      return { text: raw, themeSuppressStateBadge: false };
    }

    const scheme = inferSurfaceColorSchemeNear(el);
    let text = raw;
    let themeSuppressStateBadge = false;

    // Strong contradiction fixes (localized English copy used by Vite/React doc shells).
    if (scheme === 'light' && /\bswitch\s+to\s+light\s+mode\b/i.test(raw)) {
      text = raw.replace(/\bswitch\s+to\s+light\s+mode\b/i, 'Switch to dark mode');
      themeSuppressStateBadge = true;
    } else if (scheme === 'dark' && /\bswitch\s+to\s+dark\s+mode\b/i.test(raw)) {
      text = raw.replace(/\bswitch\s+to\s+dark\s+mode\b/i, 'Switch to light mode');
      themeSuppressStateBadge = true;
    }

    const role = (el.getAttribute('role') || '').toLowerCase();
    const tag = el.tagName.toLowerCase();
    const looksThemePhrase = /\b(light\s+mode|dark\s+mode|color\s+scheme|appearance|theme toggle)\b/i.test(text)
      || /^(dark|light)\s*$/i.test(text.trim());
    if (
      looksThemePhrase &&
      (role === 'switch' || role === 'checkbox' || tag === 'button' || tag === 'a')
    ) {
      themeSuppressStateBadge = true;
    }

    return { text, themeSuppressStateBadge };
  }

  function getSiteProfile() {
    const host = location.hostname.toLowerCase();
    const path = location.pathname.toLowerCase();

    if (host.includes('github.com')) return 'github';
    if (host.includes('wikipedia.org')) return 'wikipedia';
    if (host.includes('brightspace') || path.includes('/d2l/')) return 'brightspace';
    if (
      host.includes('amazon.') ||
      host.includes('ebay.') ||
      host.includes('etsy.') ||
      document.querySelector('[itemtype*="Product"], [data-testid*="add-to-cart"], button[name*="add"], [aria-label*="add to cart" i]')
    ) {
      return 'ecommerce';
    }
    return 'generic';
  }

  function getPrimaryContentRoot() {
    const profile = getSiteProfile();
    const selectorsByProfile = {
      github: ['main', '[role="main"]', '[data-testid="issue-viewer-issue-container"]', '[data-target="readme-toc.content"]'],
      wikipedia: ['main', '[role="main"]', '#mw-content-text', '#bodyContent'],
      brightspace: ['main', '[role="main"]', 'd2l-main'],
      ecommerce: ['main', '[role="main"]', 'article', '[itemtype*="Product"]', '[data-testid*="product"]'],
      generic: ['main', '[role="main"]', 'article', '.main-content', '#main-content', '#content']
    };

    const candidates = selectorsByProfile[profile] || selectorsByProfile.generic;
    const elements = candidates
      .flatMap(selector => Array.from(document.querySelectorAll(selector)))
      .filter((el, index, arr) => arr.indexOf(el) === index)
      .filter(el => normalizeText(el.innerText).length > 120);

    if (elements.length === 0) return document.body;

    return elements.sort((a, b) => normalizeText(b.innerText).length - normalizeText(a.innerText).length)[0];
  }

  // --- Shadow DOM piercing ---

  function pierceShadowDOM(root, collected = { links: [], text: '', buttons: [] }, depth = 0) {
    if (depth > 10) return collected;
    const children = root.childNodes || [];
    children.forEach(node => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const style = getComputedStyle(node);
      const isVisible = style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
      // Collect links
      if (node.tagName === 'A' && node.href && node.innerText?.trim()) {
        collected.links.push({
          text: (node.getAttribute('aria-label') || node.innerText || '').trim(),
          href: node.href,
          rawHref: node.getAttribute('href') || '',
          xpath: null, // shadow DOM elements not reachable via document.evaluate
        });
      }
      // Collect buttons / accordion triggers
      if ((node.tagName === 'BUTTON' || node.getAttribute('role') === 'button') && node.innerText?.trim()) {
        collected.buttons.push({ text: node.innerText.trim(), xpath: null });
      }
      // Collect visible leaf text from custom widgets and profile/contact elements.
      const text = normalizeText(node.innerText || node.textContent || '');
      if (
        isVisible &&
        text &&
        text.length > 2 &&
        text.length < 180 &&
        node.childElementCount === 0
      ) {
        collected.text += ' ' + text;
      }
      // Pierce open shadow root if present, otherwise recurse into light children
      if (node.shadowRoot) {
        pierceShadowDOM(node.shadowRoot, collected, depth + 1);
      } else {
        pierceShadowDOM(node, collected, depth + 1);
      }
    });
    return collected;
  }

  function* walkAll(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      yield node;
      if (node.shadowRoot) yield* walkAll(node.shadowRoot);
    }
  }

  function extractShadowContent() {
    const empty = { shadowNavLinks: [], shadowButtons: [], shadowContactText: '' };
    // Guard: only run if page actually has shadow roots (short-circuits on first hit)
    const hasShadowRoots = Array.prototype.some.call(document.querySelectorAll('*'), el => !!el.shadowRoot);
    if (!hasShadowRoots) return empty;

    const generic = pierceShadowDOM(document.body);

    return {
      shadowNavLinks: [],
      shadowButtons: generic.buttons,
      shadowContactText: generic.text.trim(),
    };
  }

  function extractNavStructure() {
    const sections = [];

    const UTILITY = new Set([
      'profile', 'log out', 'logout', 'notifications',
      'account settings', 'my portfolio', 'sign out', 'sign in',
      'english (united states)', 'skip to main content', 'skip navigation'
    ]);

    function extractItemsFromContainer(container) {
      const items = [];

      // Direct children matching interactive roles/tags
      const topLevel = Array.from(container.children).filter(el => {
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role') || '';
        return tag === 'li' || tag === 'a' || tag === 'button' ||
               role === 'menuitem' || role === 'treeitem' || role === 'option';
      });

      // Fall back to ul > li / ol > li if no direct matches
      const candidates = topLevel.length > 0 ? topLevel :
        Array.from(container.querySelectorAll(':scope > ul > li, :scope > ol > li'));

      candidates.forEach(el => {
        const anchor = el.tagName === 'A' ? el : el.querySelector('a, button');
        if (!anchor) return;

        const text = (
          anchor.getAttribute('aria-label') ||
          anchor.innerText ||
          anchor.textContent || ''
        ).trim();

        if (!text || text.length === 0 || text.length > 60) return;

        const href = anchor.getAttribute('href') || '';
        const hasPopup = anchor.getAttribute('aria-haspopup') === 'true' ||
                         anchor.getAttribute('aria-haspopup') === 'menu';

        let children = [];
        const nestedList = el.querySelector('ul, ol, [role="menu"], [role="group"]');
        if (nestedList) {
          children = extractItemsFromContainer(nestedList);
        }

        items.push({
          text,
          href: anchor.href || href,
          rawHref: href,
          xpath: getXPath(anchor),
          hasChildren: children.length > 0 || hasPopup,
          children
        });
      });

      // Deduplicate by text (keep first occurrence)
      return items.filter((item, i, arr) =>
        arr.findIndex(x => x.text === item.text) === i
      );
    }

    // Layer 2: Find all top-level nav containers
    const navContainers = Array.from(
      document.querySelectorAll('nav, [role="navigation"], [role="menubar"]')
    );

    navContainers.forEach(nav => {
      // Skip navs nested inside another nav
      if (nav.parentElement && nav.parentElement.closest('nav, [role="navigation"]')) return;

      let label = nav.getAttribute('aria-label');
      if (!label) {
        const labelledById = nav.getAttribute('aria-labelledby');
        if (labelledById) label = document.getElementById(labelledById)?.innerText?.trim();
      }
      if (!label) label = nav.id || 'Navigation';
      label = label.trim();

      const items = extractItemsFromContainer(nav);
      const filtered = items.filter(item => !UTILITY.has(item.text.toLowerCase()));
      if (filtered.length === 0) return;

      sections.push({ label, items: filtered });
    });

    // Layer 3: Heuristic fallback — top-of-viewport links
    if (sections.length === 0) {
      const allLinks = Array.from(document.querySelectorAll('a[href]'))
        .filter(el => {
          const rect = el.getBoundingClientRect();
          return rect.top < window.innerHeight * 0.2 && rect.top >= 0;
        })
        .map(el => ({
          text: (el.getAttribute('aria-label') || el.innerText || '').trim(),
          href: el.href,
          rawHref: el.getAttribute('href') || '',
          xpath: getXPath(el),
          hasChildren: false,
          children: []
        }))
        .filter(l => l.text && l.text.length > 0 && l.text.length <= 40)
        .filter((l, i, arr) => arr.findIndex(x => x.text === l.text) === i)
        .slice(0, 20);

      if (allLinks.length > 0) {
        sections.push({ label: 'Page Navigation', items: allLinks });
      }
    }

    // Layer 2b: app sidebars (USIRD, etc.) — often <aside> without role="navigation"
    const sidebars = document.querySelectorAll('aside, [class*="sidebar" i]');
    sidebars.forEach(aside => {
      if (aside.closest('nav, [role="navigation"]')) return;
      const label =
        aside.getAttribute('aria-label')?.trim() ||
        aside.querySelector('h1, h2, h3, nav')?.innerText?.trim() ||
        'Main menu';
      const items = [];
      const seen = new Set();
      aside.querySelectorAll('a[href], button, [role="link"], [role="menuitem"]').forEach(el => {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || el.getClientRects().length === 0) return;
        const text = normalizeText(el.getAttribute('aria-label') || el.innerText || el.textContent || '');
        if (!text || text.length > 60) return;
        const key = text.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        items.push({
          text,
          href: el.href || el.getAttribute('href') || '',
          rawHref: el.getAttribute('href') || '',
          xpath: getXPath(el),
          hasChildren: false,
          children: [],
        });
      });
      const filtered = items.filter(item => !UTILITY.has(item.text.toLowerCase()));
      if (filtered.length === 0) return;
      if (sections.some(s => s.label === label)) return;
      sections.push({ label, items: filtered });
    });

    return sections;
  }

  function extractInteractiveElements() {
    const INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'tab', 'option']);
    const SKIP_HREF_RE = /^(#|javascript:|data:|blob:)/i;
    const TEXT_INPUT_TYPES = new Set(['text', 'email', 'password', 'tel', 'number', 'search', 'url', 'date', 'month', 'week', 'time']);

    function getAccessibleName(el) {
      let name = normalizeText(
        el.getAttribute('aria-label') ||
        el.getAttribute('text') ||
        el.getAttribute('value') ||
        el.getAttribute('title') ||
        el.getAttribute('alt') ||
        el.innerText ||
        el.textContent ||
        ''
      );

      if (/^https?:\/\//.test(name)) {
        // Try aria-label on ancestor chain (up to 3 levels)
        let anc = el.parentElement;
        for (let i = 0; i < 3 && anc; i++, anc = anc.parentElement) {
          const lbl = anc.getAttribute('aria-label');
          if (lbl && lbl.trim()) { name = lbl.trim(); break; }
        }
        // Try nearest preceding heading sibling
        if (/^https?:\/\//.test(name)) {
          let sib = el.previousElementSibling;
          while (sib) {
            if (/^h[1-6]$/i.test(sib.tagName)) { name = sib.textContent.trim(); break; }
            sib = sib.previousElementSibling;
          }
        }
        // Format as hostname/…/segment
        if (/^https?:\/\//.test(name)) {
          try {
            const u = new URL(name);
            const seg = u.pathname.split('/').filter(Boolean).pop() || '';
            name = seg ? `${u.hostname}/\u2026/${seg}` : u.hostname;
          } catch { name = ''; }
        }
      }

      // For text inputs and textareas: aria-label/innerText above will be empty.
      // Resolve via <label for>, ancestor <label>, placeholder, then name/type.
      if (!name && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
        const id = el.id;
        if (id) {
          const labelEl = document.querySelector(`label[for="${id}"]`);
          if (labelEl) name = normalizeText(labelEl.textContent);
        }
        if (!name) {
          const wrappingLabel = el.closest('label');
          if (wrappingLabel) name = normalizeText(wrappingLabel.textContent);
        }
        if (!name) name = normalizeText(el.getAttribute('placeholder') || '');
        if (!name) name = el.getAttribute('name') || el.type || 'input';
      }

      return normalizeText(name);
    }

    function getLandmarkType(el) {
      let node = el.parentElement;
      while (node && node !== document.body) {
        const tag = node.tagName?.toLowerCase();
        const role = node.getAttribute?.('role')?.toLowerCase();
        if (tag === 'nav' || role === 'navigation') return 'navigation';
        if (tag === 'main' || role === 'main') return 'main';
        if (tag === 'aside' || role === 'complementary') return 'complementary';
        if (tag === 'header' || role === 'banner') return 'banner';
        if (tag === 'footer' || role === 'contentinfo') return 'contentinfo';
        node = node.parentElement;
      }
      return null;
    }

    function getTier(el, name, landmark, pageTitle) {
      const secondaryPatterns = [
        /^Actions for /i, /^More for /i, /^Options for /i,
        /^More options/i, /^Actions menu/i, /^skip to /i
      ];
      if (name.length < 2) return 'secondary';
      if (pageTitle && name === pageTitle) return 'secondary';
      if (secondaryPatterns.some(p => p.test(name))) return 'secondary';

      const tag = el.tagName?.toLowerCase();
      const role = el.getAttribute?.('role')?.toLowerCase();
      const parent = el.parentElement;
      const parentTag = parent?.tagName?.toLowerCase();
      const parentRole = parent?.getAttribute?.('role')?.toLowerCase();

      if (landmark !== null && el.getAttribute?.('aria-label')?.trim().length > 3) return 'primary';
      if (parentTag === 'nav' || parentRole === 'navigation') return 'primary';
      if (/^h[1-6]$/.test(tag) && el.querySelector('a')) return 'primary';
      if (tag === 'a' && el.closest('h1,h2,h3,h4,h5,h6')) return 'primary';
      if (role === 'menuitem' && el.closest('[aria-expanded="true"]')) return 'primary';

      return landmark !== null ? 'primary' : 'secondary';
    }

    function inferRoleFromTag(el) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'a') return 'link';
      if (tag === 'button') return 'button';
      if (tag === 'input') return TEXT_INPUT_TYPES.has(el.type) ? 'textbox' : 'button';
      if (tag === 'textarea') return 'textbox';
      return tag;
    }

    function getGroupContext(el) {
      const landmark = el.closest(
        'nav, header, footer, aside, main, [role="navigation"], [role="banner"], [role="menu"], [aria-label]'
      );
      if (!landmark) return 'main';
      return (
        landmark.getAttribute('aria-label') ||
        landmark.getAttribute('label') ||
        landmark.tagName.toLowerCase()
      );
    }

    function isVisible(el) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || el.disabled) return false;
      if (el.tagName === 'BODY') return true;
      return el.getClientRects().length > 0;
    }

    function shouldSkipInteractiveText(text) {
      const lower = text.toLowerCase();
      const exactNoise = new Set([
        'skip to content', 'skip to main content', 'skip navigation', 'privacy', 'terms',
        'cookie preferences', 'cookie settings', 'close', 'dismiss', 'more', 'menu'
      ]);
      if (/^Actions for /i.test(text)) return true;
      if (exactNoise.has(lower)) return true;
      if (/^return to /i.test(text) || /^back to /i.test(text)) return true;
      if (/is pinned\./i.test(text) || /^pin$/i.test(text) || /^unpin/i.test(text)) return true;
      if (lower.length <= 1) return true;
      return false;
    }

    function isDropdownTrigger(el) {
      if (el.getAttribute('aria-haspopup')) return true;
      if (el.hasAttribute('aria-expanded') && el.getAttribute('aria-controls')) return true;
      const wrapper = el.closest('d2l-dropdown, [class*="dropdown"]');
      if (wrapper && wrapper.querySelector('d2l-dropdown-menu, d2l-dropdown-content, [role="menu"], [role="listbox"]')) {
        return true;
      }
      return false;
    }

    function findDropdownPanel(triggerEl) {
      const controlsId = triggerEl.getAttribute('aria-controls');
      if (controlsId) {
        const panel = document.getElementById(controlsId);
        if (panel) return panel;
      }
      const wrapper = triggerEl.closest('d2l-dropdown, [aria-haspopup], [class*="dropdown"]');
      if (wrapper) {
        const panel = wrapper.querySelector('d2l-dropdown-menu, d2l-dropdown-content, [role="menu"], [role="listbox"]');
        if (panel) return panel;
      }
      return null;
    }

    function getDropdownLabel(triggerEl) {
      let cur = triggerEl;
      for (let i = 0; i < 4 && cur; i++) {
        const label = cur.getAttribute?.('aria-label') || cur.getAttribute?.('text') || cur.getAttribute?.('label');
        if (label && label.length > 1) return label;
        cur = cur.parentElement;
      }
      return triggerEl.innerText?.trim() || 'Menu';
    }

    // Clean up stale IDs from prior extraction runs
    document.querySelectorAll('[data-screen-agent-id]').forEach(el => el.removeAttribute('data-screen-agent-id'));

    // Shared state across all recursive calls
    const seenTextGroup = new Set();
    const seenHref = new Set();  // href values already collected; deduplicate same-href items
    const visited = new Set();   // element references already processed
    const itemsByEl = new Map(); // element → item, so dropdown pass can upgrade group

    function extractInteractiveElements(root, options) {
      const { insideDropdown = false, depth = 0 } = options || {};
      if (depth > 3) return [];

      const results = [];

      for (const el of walkAll(root)) {
        if (visited.has(el)) continue;

        const tag = el.tagName.toLowerCase();
        const role = (el.getAttribute('role') || '').toLowerCase();
        const isCustomEl = tag.includes('-');
        let isInteractive = false;

        if (tag === 'a') {
          const href = el.getAttribute('href') || '';
          if (href && !SKIP_HREF_RE.test(href)) isInteractive = true;
        } else if (tag === 'button') {
          isInteractive = true;
        } else if (INTERACTIVE_ROLES.has(role)) {
          isInteractive = true;
        } else if (tag === 'input' && (el.type === 'button' || el.type === 'submit')) {
          isInteractive = true;
        } else if (tag === 'textarea' || (tag === 'input' && TEXT_INPUT_TYPES.has(el.type))) {
          isInteractive = true;
        } else if (isCustomEl && (el.getAttribute('text') || el.getAttribute('href') || INTERACTIVE_ROLES.has(role))) {
          isInteractive = true;
        } else if (el.hasAttribute('onclick')) {
          isInteractive = true;
        } else if (
          el.tabIndex >= 0 &&
          (el.closest('nav, [role="navigation"], aside, [class*="sidebar" i], [class*="menu" i], [class*="nav" i]') ||
           el.getAttribute('aria-current') === 'page' ||
           el.getAttribute('aria-selected') === 'true')
        ) {
          // App portals often use router-driven list items/divs (no href, no role).
          isInteractive = true;
        } else if (el.getAttribute('to') || el.getAttribute('routerlink') || el.getAttribute('data-route')) {
          // SPA route attributes used by framework link components.
          isInteractive = true;
        }

        if (!isInteractive) continue;

        const rawAccessible = getAccessibleName(el);
        if (!rawAccessible || shouldSkipInteractiveText(rawAccessible)) continue;

        const { text, themeSuppressStateBadge } = reconcileThemeInteractiveDisplay(rawAccessible, el);

        // Visibility: skip hidden elements unless we're harvesting a collapsed dropdown panel
        if (!insideDropdown && !isVisible(el)) continue;

        // Dropdown trigger — harvest children instead of adding the trigger itself
        if (!insideDropdown && isDropdownTrigger(el)) {
          visited.add(el);
          const panel = findDropdownPanel(el);
          if (!panel) continue;

          const label = getDropdownLabel(el);
          const children = extractInteractiveElements(panel, {
            insideDropdown: true,
            depth: depth + 1,
          });

          children.forEach(child => {
            child.group = label;
            child.landmark = 'navigation';
            child.tier = 'primary';
            results.push(child);
          });
          continue;
        }

        const group = insideDropdown ? null /* set by caller */ : getGroupContext(el);
        const landmark = insideDropdown ? 'navigation' : getLandmarkType(el);
        const dedupKey = text.toLowerCase() + '\x00' + ((group || '').toLowerCase());

        // If already collected via top-level walk, let dropdown pass upgrade group/landmark
        if (itemsByEl.has(el)) {
          if (insideDropdown) {
            const existing = itemsByEl.get(el);
            existing.group = null; // will be overwritten by caller's forEach
            existing.landmark = 'navigation';
            existing.tier = 'primary';
          }
          visited.add(el);
          continue;
        }

        if (seenTextGroup.has(dedupKey)) {
          visited.add(el);
          continue;
        }

        const hrefVal = el.href || el.getAttribute('href') || '';
        if (hrefVal && seenHref.has(hrefVal)) {
          visited.add(el);
          continue;
        }
        if (hrefVal) seenHref.add(hrefVal);

        seenTextGroup.add(dedupKey);
        visited.add(el);

        const id = 'sa-' + crypto.randomUUID();
        el.dataset.screenAgentId = id;

        const tier = insideDropdown ? 'primary' : getTier(el, text, landmark, document.title);
        const state = readToggleState(el);

        const item = {
          id,
          text,
          state,
          themeSuppressStateBadge,
          href: el.href || el.getAttribute('href') || '',
          role: role || inferRoleFromTag(el),
          tag,
          group,
          landmark,
          tier,
          visible: true
        };
        results.push(item);
        itemsByEl.set(el, item);
      }

      return results;
    }

    const allItems = extractInteractiveElements(document.body, { insideDropdown: false, depth: 0 });

    // ── Direct menu scan ─────────────────────────────────────────────────────
    // Brightspace (d2l) dropdown triggers are custom elements that don't match
    // standard interactive selectors, so we never visit them in the main walk.
    // Instead, scan for menu containers directly (including inside shadow roots)
    // and harvest their items unconditionally.
    const MENU_ITEM_TAGS = new Set(['d2l-menu-item', 'd2l-menu-item-link']);
    const menuItems = [];

    for (const menuEl of walkAll(document.body)) {
      const tag = menuEl.tagName.toLowerCase();
      const role = menuEl.getAttribute('role') || '';
      const isMenu = tag === 'd2l-menu' || role === 'menu' || role === 'listbox';
      if (!isMenu) continue;

      const menuLabel =
        normalizeText(menuEl.getAttribute('aria-label') || menuEl.getAttribute('label')) ||
        'Menu';

      for (const child of walkAll(menuEl)) {
        const ctag = child.tagName.toLowerCase();
        const crole = child.getAttribute('role') || '';
        if (!MENU_ITEM_TAGS.has(ctag) && crole !== 'menuitem') continue;

        // Skip if already tagged by the main extraction pass
        if (child.dataset.screenAgentId) continue;

        const rawMenu = getAccessibleName(child);
        if (!rawMenu || shouldSkipInteractiveText(rawMenu)) continue;

        const { text, themeSuppressStateBadge } = reconcileThemeInteractiveDisplay(rawMenu, child);

        // Filter back-navigation noise
        if (/^Return to previous menu/i.test(rawMenu)) continue;
        if (/^Return to /i.test(rawMenu)) continue;
        if (/^Back to /i.test(rawMenu)) continue;

        const id = 'sa-' + crypto.randomUUID();
        child.dataset.screenAgentId = id;

        const tier = getTier(child, text, 'navigation', document.title);
        const state = readToggleState(child);

        menuItems.push({
          id,
          text,
          state,
          themeSuppressStateBadge,
          href: child.href || child.getAttribute('href') || '',
          role: crole || ctag,
          tag: ctag,
          group: menuLabel,
          landmark: 'navigation',
          tier,
          visible: true,
        });
      }
    }

    // Merge and dedupe by text, preferring entries with specific group labels
    // over generic landmark assignments ('main', 'navigation', empty).
    const GENERIC_GROUPS = new Set(['main', 'navigation', '', null]);
    const seen = new Map();
    for (const item of [...allItems, ...menuItems]) {
      const existing = seen.get(item.text);
      if (!existing) {
        seen.set(item.text, item);
      } else {
        const existingIsGeneric = GENERIC_GROUPS.has(existing.group?.toLowerCase() ?? null);
        const currentIsGeneric  = GENERIC_GROUPS.has(item.group?.toLowerCase() ?? null);
        if (existingIsGeneric && !currentIsGeneric) {
          seen.set(item.text, item);
        }
      }
    }
    return Array.from(seen.values());
  }

  /**
   * Extract a structured page representation from the DOM.
   * Returns: { title, url, gistText, headings, landmarks, links, segments }
   */

  function extractBrightspaceCourseName() {
    // document.title is usually "Course Name - D2L" or "Page - Course Name - Brightspace"
    const parts = document.title.split(/\s*[-–|]\s*/);
    // Course name is usually the longest segment that isn't "Brightspace" or "D2L"
    const skip = new Set(["brightspace", "d2l", "d2l brightspace", "home"]);
    const candidate = parts
      .map(p => p.trim())
      .filter(p => p.length > 3 && !skip.has(p.toLowerCase()))
      .sort((a, b) => b.length - a.length)[0];
    if (candidate) return candidate;

    // Fallback: d2l-breadcrumb shadow DOM
    for (const el of walkAll(document.body)) {
      const tag = el.tagName?.toLowerCase();
      if (tag === "d2l-breadcrumb-item" || tag === "d2l-navigation-link") {
        const text = (el.getAttribute("text") || el.getAttribute("aria-label") || el.textContent || "").trim();
        if (text && text.length > 3 && !skip.has(text.toLowerCase())) return text;
      }
    }
    return null;
  }

  function extractPageStructure() {
    const doc = document;
    const contentRoot = getPrimaryContentRoot();

    // --- Headings ---
    // Exclude headings that live in page chrome (nav, sidebar, TOC, footer, navboxes).
    // Filter on the DOM element before mapping so we retain the element reference.
    function isInsideChrome(el) {
      return el.closest(
        'nav, [role="navigation"], aside, [role="complementary"], footer, [role="contentinfo"], #toc, .navbox, .navtable, .sidebar, .mw-stack'
      ) !== null;
    }
    const headingEls = contentRoot.querySelectorAll('h1,h2,h3,h4,h5,h6');
    const headings = Array.from(headingEls)
      .filter(el => !isInsideChrome(el))
      .map((el) => ({
        level: parseInt(el.tagName[1]),
        text: normalizeText(el.innerText),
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
    function resolveLabelledByText(value) {
      if (!value) return '';
      return normalizeText(
        value
          .split(/\s+/)
          .map(id => document.getElementById(id)?.innerText || document.getElementById(id)?.textContent || '')
          .join(' ')
      );
    }
    landmarkSelectors.forEach(sel => {
      doc.querySelectorAll(sel).forEach(el => {
        if (seenLandmarks.has(el)) return;
        seenLandmarks.add(el);
        const label = el.getAttribute('aria-label')
          || resolveLabelledByText(el.getAttribute('aria-labelledby') || '')
          || el.getAttribute('role')
          || el.tagName.toLowerCase();
        landmarks.push({ role: el.getAttribute('role') || el.tagName.toLowerCase(), label, xpath: getXPath(el) });
      });
    });


    // --- Shadow DOM ---
    const shadowContent = extractShadowContent();

    // --- Links & structured extras ---
    const mainContentLinks = mergeContentLinks(
      extractMainContentLinks(contentRoot),
      extractBrightspaceHomeCourses()
    );
    const menuLinks = extractMenuLinks();
    const forms = extractForms();
    const contactInfo = extractContactInfo(shadowContent.shadowContactText);
    const infoCards = extractInfoCards(contentRoot);
    const keyActionLinks = extractKeyActionLinks();
    const links = mainContentLinks; // kept for backwards compat

    // --- Text segments for LLM context ---
    // Pull text from meaningful containers, skip boilerplate
    const skipTags = new Set(['SCRIPT','STYLE','NOSCRIPT','SVG','IFRAME','OBJECT','HEAD','META','LINK']);
    const segments = [];
    const walker = document.createTreeWalker(
      contentRoot,
      NodeFilter.SHOW_ELEMENT,
      {
        acceptNode(node) {
          if (skipTags.has(node.tagName)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );

    const meaningfulTags = new Set(['P','LI','TD','TH','BLOCKQUOTE','FIGCAPTION','DT','DD','ARTICLE','SECTION']);
    const segmentTexts = new Set();

    function pushSegment(tag, text, xpath, heading) {
      const normalized = normalizeText(text);
      if (!normalized || normalized.length < 25) return;
      const key = normalized.slice(0, 220);
      if (segmentTexts.has(key)) return;
      segmentTexts.add(key);
      segments.push({ tag, text: normalized.slice(0, 600), xpath, parentHeading: heading ?? null });
    }

    let currentHeading = null;

    while (walker.nextNode()) {
      const el = walker.currentNode;

      if (/^H[1-6]$/.test(el.tagName) && !isInsideChrome(el)) {
        currentHeading = { text: normalizeText(el.innerText), level: parseInt(el.tagName[1]) };
      }

      if (meaningfulTags.has(el.tagName)) {
        pushSegment(el.tagName.toLowerCase(), el.innerText?.trim(), getXPath(el), currentHeading);
      }
    }

    // Labeled widgets/cards often carry the answer users want on app-like pages,
    // but they are frequently built from divs/custom elements instead of paragraphs.
    currentHeading = null;
    for (const el of walkAll(contentRoot)) {
      const tag = el.tagName.toLowerCase();

      if (/^H[1-6]$/.test(el.tagName) && !isInsideChrome(el)) {
        currentHeading = { text: normalizeText(el.innerText || el.textContent || ''), level: parseInt(el.tagName[1]) };
      }

      const role = el.getAttribute?.('role')?.toLowerCase();
      const isWidget =
        role === 'region' ||
        tag === 'aside' ||
        tag.includes('-') ||
        el.classList?.contains('d2l-widget') ||
        el.classList?.contains('d2l-tile');

      if (!isWidget) continue;

      const rawText = normalizeText(el.innerText || el.textContent || '');
      if (!rawText || rawText.length < 25 || rawText.length > 700) continue;

      let label = el.getAttribute('aria-label') || '';
      if (!label) {
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          label = normalizeText(document.getElementById(labelledBy)?.innerText || '');
        }
      }
      if (!label) {
        const heading = el.querySelector?.('h1,h2,h3,h4,h5,h6,[role="heading"]');
        if (heading) label = normalizeText(heading.innerText || heading.textContent || '');
      }

      const text = label && !rawText.toLowerCase().startsWith(label.toLowerCase())
        ? `${label}: ${rawText}`
        : rawText;

      pushSegment(tag, text, getXPath(el), currentHeading);
    }

    // --- Gist text: first ~1500 chars of main content ---
    const gistText = normalizeText(contentRoot.innerText || '').slice(0, 2000);

    if (shadowContent.shadowContactText) {
      segments.push({
        tag: 'shadow',
        text: shadowContent.shadowContactText.slice(0, 600),
        xpath: null,
        parentHeading: null,
      });
    }

    const deduped = segments.filter((s, i) =>
      !segments.some((other, j) => j !== i && other.text.includes(s.text))
    );

    const allMenuLinks = menuLinks;

    return {
      title: doc.title,
      courseName: getSiteProfile() === 'brightspace' ? extractBrightspaceCourseName() : null,
      url: location.href,
      gistText,
      headings,
      landmarks,
      links,
      forms,
      contactInfo,
      infoCards,
      keyActionLinks,
      menuLinks: allMenuLinks,
      navSections: extractNavStructure(),
      interactiveElements: extractInteractiveElements(),
      mainContentLinks,
      segments: deduped,
      shadowNavLinks: shadowContent.shadowNavLinks,
      shadowButtons: shadowContent.shadowButtons,
      shadowContactText: shadowContent.shadowContactText,
    };
  }

  /** Course tiles on Brightspace home — often lack href until shadow DOM hydrates. */
  function extractBrightspaceHomeCourses() {
    if (getSiteProfile() !== 'brightspace') return [];

    const widget =
      document.querySelector('d2l-my-courses') ||
      document.querySelector('d2l-enrollment-card-grid') ||
      document.querySelector('[class*="my-courses" i]');
    if (!widget) return [];

    const COURSE_HREF = /\/d2l\/(home|le)\//i;
    const SKIP_TEXT = /^(select a course|my courses|view all|show all|pinned|all|organizations|course image)$/i;
    const seen = new Set();
    const results = [];

    function addCourse(el, text, href) {
      const normalized = normalizeText(text);
      if (!normalized || normalized.length < 3 || SKIP_TEXT.test(normalized)) return;
      const key = (href || normalized).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);

      if (!el.dataset.screenAgentId) {
        el.dataset.screenAgentId = 'sa-' + crypto.randomUUID();
      }

      results.push({
        text: normalized.slice(0, 100),
        href: href || '',
        rawHref: el.getAttribute('href') || '',
        xpath: getXPath(el),
        id: el.dataset.screenAgentId,
      });
    }

    for (const el of walkAll(widget)) {
      const tag = el.tagName.toLowerCase();
      const rawHref = el.getAttribute('href') || '';
      let resolvedHref = '';
      if (rawHref) {
        try {
          const u = new URL(rawHref, window.location.href);
          if (COURSE_HREF.test(u.pathname)) resolvedHref = u.href;
        } catch { /* ignore */ }
      }
      if (!resolvedHref && tag === 'a' && el.href && COURSE_HREF.test(el.href)) {
        resolvedHref = el.href;
      }

      const isCourseTile =
        tag === 'd2l-enrollment-card' ||
        tag === 'd2l-link' ||
        (tag.includes('enrollment') && !!rawHref) ||
        (tag === 'a' && !!resolvedHref);

      if (!isCourseTile) continue;

      let text =
        el.getAttribute('aria-label') ||
        el.getAttribute('text') ||
        el.getAttribute('heading') ||
        el.innerText ||
        '';
      if (tag.includes('card') || tag.includes('tile')) {
        const titleEl = el.querySelector(
          'h2, h3, [class*="title" i], d2l-card-heading, [slot="header"]'
        );
        if (titleEl) {
          text = titleEl.getAttribute('aria-label') || titleEl.getAttribute('text') || titleEl.innerText || text;
        }
      }

      if (resolvedHref || tag === 'd2l-enrollment-card' || tag.includes('enrollment-card')) {
        addCourse(el, text, resolvedHref);
      }
    }

    return results.slice(0, 25);
  }

  function mergeContentLinks(...groups) {
    const seen = new Set();
    const merged = [];
    for (const links of groups) {
      for (const l of links) {
        const key = (l.href || l.text || '').toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(l);
      }
    }
    return merged;
  }

  function extractMainContentLinks(contentRoot) {
    const GENERIC = new Set(['here','click','link','more','read more','log in','login','edit','reply']);
    const NOISY = [/^edit /i, /^jump to /i, /^skip to /i];
    const EXCLUDED = 'nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';
    let linkEls;
    if (contentRoot) {
      linkEls = Array.from(contentRoot.querySelectorAll('a[href]'));
    } else {
      const chromeEls = new Set(Array.from(document.querySelectorAll(EXCLUDED)));
      linkEls = Array.from(document.querySelectorAll('a[href]')).filter(el =>
        !Array.from(chromeEls).some(c => c.contains(el))
      );
    }

    // Convert light DOM links to plain objects early so the shadow pass
    // can append plain objects of the same shape without touching the DOM again.
    const lightLinks = linkEls.map(el => ({
      text: normalizeText(el.getAttribute('aria-label') || el.innerText || ''),
      href: el.href,
      rawHref: el.getAttribute('href') || '',
      xpath: getXPath(el),
    }));

    // Shadow DOM pierce pass (Brightspace only).
    // Two kinds of elements are captured:
    //   1. <a> elements inside shadow roots — common case.
    //   2. Custom elements (tag contains '-') with an href attribute —
    //      covers d2l-card[href="…"] and similar components where the
    //      link IS the custom element, not an inner <a>.
    // Text resolution: for shadow <a> elements whose innerText is empty
    // (course title lives in slotted light-DOM, not the shadow subtree),
    // fall back to the shadow HOST element's aria-label / text attr /
    // innerText, which Chrome's innerText DOES include slot content for.
    const shadowLinks = [];
    if (getSiteProfile() === 'brightspace') {
      const lightHrefs = new Set(linkEls.map(el => el.href).filter(Boolean));
      const root = contentRoot || document.body;

      for (const el of walkAll(root)) {
        const tag = el.tagName;
        const rawHref = el.getAttribute('href');
        if (!rawHref) continue;

        const isAnchor = tag === 'A';
        const isCustomEl = tag.includes('-');
        if (!isAnchor && !isCustomEl) continue;

        // <a> must be inside a shadow root (light DOM already captured above)
        if (isAnchor && !(el.getRootNode() instanceof ShadowRoot)) continue;

        // Validate and resolve URL
        let resolvedHref;
        try {
          const u = new URL(rawHref, window.location.href);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
          resolvedHref = u.href;
        } catch { continue; }

        if (lightHrefs.has(resolvedHref)) continue;

        // Resolve accessible text.
        // Priority: aria-label attr → text attr → innerText (includes shadow+slot).
        // For shadow <a> specifically: if all three are empty the title is in the
        // slotted content of the host — read it off the host element instead.
        let text = normalizeText(
          el.getAttribute('aria-label') ||
          el.getAttribute('text') ||
          el.getAttribute('label') ||
          el.innerText || ''
        );
        if (!text && isAnchor) {
          const host = el.getRootNode()?.host;
          if (host) {
            text = normalizeText(
              host.getAttribute('aria-label') ||
              host.getAttribute('text') ||
              host.getAttribute('label') ||
              host.innerText || ''
            );
          }
        }
        if (!text || text.length <= 1) continue;

        shadowLinks.push({ text, href: resolvedHref, rawHref, xpath: null });
        lightHrefs.add(resolvedHref); // prevent duplicate shadow entries
      }
    }

    const seenHrefs = new Set();
    return [...lightLinks, ...shadowLinks]
      .filter(l => {
        if (l.text.length <= 1) return false;
        if (GENERIC.has(l.text.toLowerCase())) return false;
        if (NOISY.some(pattern => pattern.test(l.text))) return false;
        try { const u = new URL(l.href); if (u.protocol !== 'http:' && u.protocol !== 'https:') return false; }
        catch { if (!l.href.startsWith('/') && !l.href.startsWith('#')) return false; }
        if (seenHrefs.has(l.href)) return false;
        seenHrefs.add(l.href);
        return true;
      })
      .slice(0, 40);
  }

  function extractMenuLinks() {
    const EXCLUDED_FROM_MENUS = 'header, footer, [role="banner"], [role="contentinfo"]';
    const seen = new Set();
    const selectors = [
      'nav a',
      '[role="navigation"] a',
      'nav button',
      '[role="navigation"] button',
      'nav [role="link"]',
      'nav [role="menuitem"]',
      '[role="navigation"] [role="link"]',
      '[role="navigation"] [role="menuitem"]',
      'aside [role="link"]',
      'aside [role="menuitem"]'
    ].join(', ');

    return Array.from(document.querySelectorAll(selectors))
      .filter(el => !el.closest(EXCLUDED_FROM_MENUS))
      .filter(el => {
        const nav = el.closest('nav, [role="navigation"]');
        const inSidebar = !!el.closest('aside, [class*="sidebar" i], [class*="menu" i]');
        if (!nav && !inSidebar) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || el.getClientRects().length === 0) return false;
        if (nav.closest('header, [role="banner"]')) return true;
        const label = (nav.getAttribute('aria-label') || nav.getAttribute('id') || '').toLowerCase();
        if (label.includes('main') || label.includes('primary') || label.includes('tab') || label.includes('view')) return true;
        const rect = nav.getBoundingClientRect();
        const pageHeight = document.documentElement.scrollHeight;
        if (rect.top < pageHeight * 0.2) return true;
        return inSidebar;
      })
      .map(el => ({
        id: (el.dataset.screenAgentId ||= ('sa-' + crypto.randomUUID())),
        text: (el.getAttribute('aria-label') || el.innerText || '').trim(),
        href: el.href,
        rawHref: el.getAttribute('href') || '',
        xpath: getXPath(el),
      }))
      .filter(l => {
        if (!l.text || l.text.length <= 1) return false;
        if (l.text.length > 60) return false;
        const key = `${l.text.toLowerCase()}::${l.href || l.rawHref || l.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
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

  function extractContactInfo(extraText = "") {
    const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
    const phoneRe = /(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/g;

    let visibleText = (document.body.innerText || '') + ' ' + extraText;

    // Use walkAll to pierce shadow DOM and find profile/bio elements
    for (const el of walkAll(document.body)) {
      const cls = el.className || '';
      if (typeof cls !== 'string') continue;
      if (
        cls.includes('profile') ||
        cls.includes('bio') ||
        cls.includes('instructor') ||
        cls.includes('contact') ||
        cls.includes('about-me')
      ) {
        visibleText += ' ' + (el.textContent || '');
      }
    }

    const emails = [...new Set(visibleText.match(emailRe) || [])];
    const phones = [...new Set(
      (visibleText.match(phoneRe) || [])
        .map(p => p.trim())
        .filter(p => /[\s.\-()+]/.test(p))
    )];

    return { emails, phones };
  }

  function extractInfoCards(root = document.body) {
    const cards = [];
    const seen = new Set();
    const candidates = Array.from(root.querySelectorAll('[role="region"], aside, .d2l-widget, .d2l-tile'));

    for (const el of candidates) {
      let label = normalizeText(el.getAttribute('aria-label') || '');
      if (!label) {
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) label = normalizeText(document.getElementById(labelledBy)?.innerText || '');
      }
      if (!label) {
        const heading = el.querySelector('h1,h2,h3,h4,h5,h6,[role="heading"]');
        if (heading) label = normalizeText(heading.innerText || heading.textContent || '');
      }

      const text = normalizeText(el.innerText || el.textContent || '');
      if (!label || !text || text.length < 20) continue;

      const key = `${label}::${text.slice(0, 120)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const lines = text.split(/\n+/).map(normalizeText).filter(Boolean);
      const lineWithoutLabel = lines.find(line => line.toLowerCase() !== label.toLowerCase());

      const email = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0] || null;
      const phone = text.match(/(\+?1?\s?)?(\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/)?.[0]?.trim() || null;
      const officeMatch = text.match(/Office:\s*([^\n]+)/i);
      const office = officeMatch?.[1]?.trim() || null;

      cards.push({
        label,
        text: text.slice(0, 700),
        primaryText: lineWithoutLabel || null,
        email,
        phone,
        office,
        xpath: getXPath(el),
      });
    }

    return cards;
  }

  function extractKeyActionLinks() {
    const ACTION_WORDS = [
      'apply', 'download', 'submit', 'register', 'sign up', 'login', 'log in',
      'book', 'schedule', 'buy', 'buy now', 'checkout', 'add to cart', 'add to bag',
      'enroll', 'contact', 'get started', 'learn more', 'request', 'donate',
      'subscribe', 'join', 'start', 'continue', 'next', 'save'
    ];
    const EXCLUDED = 'nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';
    const selectors = 'a[href], button, input[type="submit"], input[type="button"], [role="button"]';
    const seen = new Set();

    return Array.from(document.querySelectorAll(selectors))
      .filter(el => !el.closest(EXCLUDED))
      .filter(el => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
      })
      .map(el => {
        if (!el.dataset.screenAgentId) {
          el.dataset.screenAgentId = 'sa-' + crypto.randomUUID();
        }
        return {
          id: el.dataset.screenAgentId,
          text: normalizeText(el.getAttribute('aria-label') || el.innerText || el.value || ''),
          href: el.href || el.getAttribute('href') || '',
          rawHref: el.getAttribute('href') || '',
          xpath: getXPath(el),
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || el.tagName.toLowerCase(),
        };
      })
      .filter(item => {
        if (!item.text) return false;
        const lower = item.text.toLowerCase();
        if (!ACTION_WORDS.some(w => lower.includes(w))) return false;
        const key = `${lower}::${item.href || item.xpath}`;
        if (seen.has(key)) return false;
        seen.add(key);
        if (!item.href) return true;
        try {
          const u = new URL(item.href, window.location.href);
          return u.protocol === 'http:' || u.protocol === 'https:';
        } catch {
          return item.rawHref.startsWith('/') || item.rawHref.startsWith('#');
        }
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

  function resolveActivationTarget(msg) {
    let el = document.querySelector(`[data-screen-agent-id="${msg.id}"]`);
    if (!el) {
      for (const node of walkAll(document.body)) {
        if (node.dataset?.screenAgentId === msg.id) {
          el = node;
          break;
        }
      }
    }

    if (!el && msg.text) {
      for (const candidate of walkAll(document.body)) {
        const tag = candidate.tagName?.toLowerCase();
        const role = (candidate.getAttribute?.('role') || '').toLowerCase();
        const isMatch =
          tag === 'a' ||
          tag === 'button' ||
          role === 'link' ||
          role === 'button' ||
          role === 'menuitem' ||
          role === 'tab';
        if (!isMatch) continue;
        const name = (candidate.getAttribute('aria-label') || candidate.getAttribute('text') || candidate.innerText || '').trim();
        if (name === msg.text) {
          el = candidate;
          break;
        }
      }
    }

    return el || null;
  }

  // --- Message listener ---
  if (canUseRuntime()) chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'EXTRACT_PAGE') {
      sendResponse({ ok: true, data: extractPageStructure() });
    } else if (msg.type === 'SCROLL_TO_XPATH') {
      const ok = scrollToXPath(msg.xpath);
      sendResponse({ ok });
    } else if (msg.type === 'ACTIVATE_ELEMENT') {
      const el = resolveActivationTarget(msg);

      if (!el) { sendResponse({ success: false, reason: 'not_found' }); return true; }

      const logLabel = msg.text
        || el.getAttribute?.('aria-label')
        || normalizeText(el.innerText || '').slice(0, 120);
      console.log('[Screen Agent] ACTIVATE_ELEMENT: about to activate', {
        screenAgentId: msg.id,
        tag: el.tagName,
        role: el.getAttribute?.('role'),
        label: logLabel || '(no label)',
      });

      const href = el.href || el.getAttribute('href');
      if (href && !href.startsWith('#') && !href.startsWith('javascript:') && !href.startsWith('data:')) {
        try {
          const url = new URL(href, window.location.href).href;
          // Use a single navigation path to avoid duplicate route events.
          window.location.assign(url);
          sendResponse({ success: true, method: 'href' });
          return true;
        } catch (e) { /* fall through to click */ }
      }

      // No usable href — dispatch a real MouseEvent
      if (typeof el.click === 'function') {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          view: window,
          button: 0
        }));
      }
      sendResponse({ success: true, method: 'click' });
      return true;
    } else if (msg.type === 'FILL_FIELD') {
      const el = resolveActivationTarget(msg);

      if (!el) { sendResponse({ success: false, reason: 'not_found' }); return true; }

      const TEXT_INPUT_TYPES = new Set(['text', 'email', 'number', 'tel', 'password', 'search', 'url', 'date', 'month', 'week', 'time']);
      function isTextLikeEl(node) {
        const t = node.tagName.toLowerCase();
        const itype = (node.getAttribute('type') || 'text').toLowerCase();
        return (t === 'input' && TEXT_INPUT_TYPES.has(itype)) || t === 'textarea';
      }

      let target;
      if (isTextLikeEl(el)) {
        console.log('[Screen Agent] FILL_FIELD: used resolved element directly', { tag: el.tagName, id: msg.id });
        target = el;
      } else {
        const child = el.querySelector(
          'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]), textarea'
        );
        if (child) {
          console.log('[Screen Agent] FILL_FIELD: drilled down to child input', { childTag: child.tagName, childType: child.getAttribute('type'), parentTag: el.tagName, id: msg.id });
          target = child;
        } else {
          console.log('[Screen Agent] FILL_FIELD: no fillable target found', { resolvedTag: el.tagName, id: msg.id });
          sendResponse({ success: false, reason: 'not_a_text_field' });
          return true;
        }
      }

      const value = msg.value ?? '';
      target.focus();

      const proto = target.tagName.toLowerCase() === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      nativeSetter.call(target, value);

      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));

      const finalValue = target.value;
      if (finalValue === value) {
        sendResponse({ success: true, finalValue });
      } else {
        sendResponse({ success: false, reason: 'value_mismatch', finalValue });
      }
      return true;
    } else if (msg.type === 'SEARCH_AND_SUBMIT') {
      const el = resolveActivationTarget({ id: msg.input_id });

      if (!el) { sendResponse({ success: false, reason: 'not_found' }); return true; }

      const TEXT_INPUT_TYPES = new Set(['text', 'email', 'number', 'tel', 'password', 'search', 'url', 'date', 'month', 'week', 'time']);
      const tag = el.tagName.toLowerCase();
      const itype = (el.getAttribute('type') || 'text').toLowerCase();
      const isTextLike = (tag === 'input' && TEXT_INPUT_TYPES.has(itype)) || tag === 'textarea';
      if (!isTextLike) { sendResponse({ success: false, reason: 'not_a_text_field' }); return true; }

      el.focus();

      const proto = el.tagName.toLowerCase() === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      nativeSetter.call(el, msg.query);

      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));

      if (el.value !== msg.query) {
        sendResponse({ success: false, reason: 'value_mismatch', finalValue: el.value });
        return true;
      }

      if (msg.submit_id) {
        const submitEl = resolveActivationTarget({ id: msg.submit_id });
        if (submitEl) {
          submitEl.click();
          sendResponse({ success: true, query: msg.query, method: 'button_click' });
          return true;
        }
      }

      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      sendResponse({ success: true, query: msg.query, method: 'enter_key' });
      return true;
    } else if (msg.type === 'QUERY_TOGGLE_STATE') {
      const el = resolveActivationTarget(msg);
      if (!el) {
        sendResponse({ ok: false, reason: 'not_found' });
      } else {
        sendResponse({ ok: true, state: readToggleState(el) });
      }
      return true;
    } else if (msg.type === 'WRITE_LIVE_REGION') {
      const region = document.getElementById('screen-agent-live');
      if (region) {
        region.textContent = ' ';
        setTimeout(() => {
          region.textContent = msg.text;
        }, 100);
        sendResponse({ ok: true });
      }
    } else if (msg.type === 'ACTIVATE_VOICE') {
      safeRuntimeSendMessage({type: 'ACTIVATE_VOICE'});
      sendResponse({ ok: true });
    }
    else if (msg.type === 'PING') {
      sendResponse({ ok: true });
    }
    return true; // keep channel open for async
  });

  // --- MutationObserver for dynamic content ---
  let _mutationDebounce = null;
  let _lastMutationNotify = 0;
  const MUTATION_DEBOUNCE_MS = 1500;
  const MUTATION_MIN_INTERVAL_MS = 5000;

  function notifyContentMutatedDebounced() {
    clearTimeout(_mutationDebounce);
    _mutationDebounce = setTimeout(() => {
      const now = Date.now();
      if (now - _lastMutationNotify < MUTATION_MIN_INTERVAL_MS) {
        console.log('[Mutation-Debug] Mutation ignored', { reason: 'throttled' });
        return;
      }
      _lastMutationNotify = now;
      console.log('[Mutation-Debug] Notifying background of content change');
      safeRuntimeSendMessage({ type: 'CONTENT_MUTATED', url: window.location.href });
    }, MUTATION_DEBOUNCE_MS);
  }

  function setupMutationObserver() {
    const target = document.body;
    if (!target) {
      console.log('[Mutation-Debug] Mutation ignored', { reason: 'no-body' });
      return;
    }
    const observedRoots = new WeakSet();
    const subtreeOpts = { childList: true, subtree: true };
    const observer = new MutationObserver(mutations => {
      console.log('[Mutation-Debug] Mutation batch received', {
        count: mutations.length,
        types: [...new Set(mutations.map(m => m.type))],
        attributeNames: [...new Set(mutations.filter(m => m.type === 'attributes').map(m => m.attributeName))],
        addedNodeCount: mutations.reduce((n, m) => n + (m.addedNodes?.length || 0), 0),
        removedNodeCount: mutations.reduce((n, m) => n + (m.removedNodes?.length || 0), 0),
        sampleTargets: mutations.slice(0, 3).map(m => ({
          type: m.type,
          tag: m.target?.tagName,
          id: m.target?.id,
          cls: typeof m.target?.className === 'string' ? m.target.className.slice(0, 60) : '',
        })),
      });
      // Attach to newly created open shadow roots so shadow-only updates are observed.
      for (const m of mutations) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== Node.ELEMENT_NODE) continue;
          if (n.shadowRoot && !observedRoots.has(n.shadowRoot)) {
            observer.observe(n.shadowRoot, subtreeOpts);
            observedRoots.add(n.shadowRoot);
          }
          if (n.querySelectorAll) {
            for (const host of n.querySelectorAll('*')) {
              if (host.shadowRoot && !observedRoots.has(host.shadowRoot)) {
                observer.observe(host.shadowRoot, subtreeOpts);
                observedRoots.add(host.shadowRoot);
              }
            }
          }
        }
      }

      const significantStructure = mutations.some(m =>
        m.type === 'childList' &&
        (Array.from(m.addedNodes).some(n => n.nodeType === 1) ||
         Array.from(m.removedNodes).some(n => n.nodeType === 1))
      );
      if (!significantStructure) {
        console.log('[Mutation-Debug] Mutation ignored', { reason: 'non-structure' });
        return;
      }

      notifyContentMutatedDebounced();
    });

    observer.observe(target, subtreeOpts);
    observedRoots.add(target);

    // Observe all currently open shadow roots.
    for (const el of document.querySelectorAll('*')) {
      if (el.shadowRoot && !observedRoots.has(el.shadowRoot)) {
        observer.observe(el.shadowRoot, subtreeOpts);
        observedRoots.add(el.shadowRoot);
      }
    }

    // Light/dark themes often flip `class` / `data-theme` on html or body only (no childList mutations).
    const themeAttrOpts = {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-mode'],
    };
    const themeObserver = new MutationObserver(mutations => {
      console.log('[Mutation-Debug] Mutation batch received', {
        count: mutations.length,
        types: [...new Set(mutations.map(m => m.type))],
        attributeNames: [...new Set(mutations.filter(m => m.type === 'attributes').map(m => m.attributeName))],
        addedNodeCount: mutations.reduce((n, m) => n + (m.addedNodes?.length || 0), 0),
        removedNodeCount: mutations.reduce((n, m) => n + (m.removedNodes?.length || 0), 0),
        sampleTargets: mutations.slice(0, 3).map(m => ({
          type: m.type,
          tag: m.target?.tagName,
          id: m.target?.id,
          cls: typeof m.target?.className === 'string' ? m.target.className.slice(0, 60) : '',
        })),
      });
      notifyContentMutatedDebounced();
    });
    themeObserver.observe(document.documentElement, themeAttrOpts);
    themeObserver.observe(target, themeAttrOpts);
  }

  setupMutationObserver();

  // -- SR Live Region -----------

  function injectLiveRegion() {
    if (document.getElementById('screen-agent-live')) return;

    const div = document.createElement('div');
    div.id = 'screen-agent-live';
    div.setAttribute('role', 'status');
    div.setAttribute('aria-live', 'assertive');
    div.setAttribute('aria-atomic', 'true');
    div.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;';
    document.body.appendChild(div);
  }

  injectLiveRegion();

})();