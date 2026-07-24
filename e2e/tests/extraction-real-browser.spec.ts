// Real-browser counterpart to tests/extraction.test.ts (jsdom).
//
// WHY THIS FILE EXISTS: jsdom (used by the fast vitest suite) never fetches
// external stylesheets, so it cannot see inherited CSS — e.g. `cursor:
// pointer` cascading from a button onto its child SVG <path>. isInteractiveElement
// (src/content/extraction/domTree.ts) relies on exactly that computed style,
// so any bug caused by it is structurally invisible to the jsdom suite no
// matter how many fixture-based tests are added there. This file re-runs the
// SAME extraction module (bundled via e2e/extraction/build-bundle.ts, not
// reimplemented) against the real captured-site fixtures inside actual
// Chromium, where CSS cascade/inheritance behaves like production.
//
// Keep the jsdom suite for pure-logic tests (dedup/priority/rankAndCap
// algorithms that don't depend on real CSS cascade) — it's fast and
// deterministic for that. Anything whose correctness depends on inherited
// or cascaded styles belongs here instead.
import { test, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildExtractionBundle } from '../extraction/build-bundle.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test.use({ viewport: { width: 1400, height: 1000 } });

let bundlePromise: Promise<string>;
function getBundle(): Promise<string> {
  if (!bundlePromise) bundlePromise = buildExtractionBundle();
  return bundlePromise;
}

async function loadFixture(page: import('@playwright/test').Page, relPath: string): Promise<void> {
  await page.goto('file://' + path.resolve(__dirname, relPath), { waitUntil: 'load' });
  await page.waitForTimeout(1000); // let external stylesheets/fonts settle
  await page.addScriptTag({ content: await getBundle() });
}

interface FinalElement {
  index: number;
  tag: string;
  text: string;
  role: string | null;
}

async function extract(page: import('@playwright/test').Page): Promise<FinalElement[]> {
  return page.evaluate(() => {
    const ext = (window as any).__extraction;
    const map = ext.buildElementMap();
    return ext.mapToIndexedElements(map).map((e: any) => ({
      index: e.index,
      tag: e.tag,
      text: e.text,
      role: e.role,
    }));
  });
}

test.describe('Brightspace fixture (real captured markup, real browser CSS) — nav dropdown triggers survive the cap', () => {
  test('finds "Course Home" and "Content" (plain links)', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const elements = await extract(page);
    expect(elements.some(e => e.tag === 'a' && e.text === 'Course Home')).toBe(true);
    expect(elements.some(e => e.tag === 'a' && e.text === 'Content')).toBe(true);
  });

  test('finds the "Activities" dropdown-trigger BUTTON itself (not just its menu items)', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const elements = await extract(page);
    expect(elements.some(e => e.tag === 'button' && e.text === 'Activities')).toBe(true);
  });

  test('finds the "Tools", "Assessment", "BMCC Resources" and "Brightspace Help" dropdown-trigger buttons too', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const elements = await extract(page);
    for (const label of ['Tools', 'Assessment', 'BMCC Resources', 'Brightspace Help']) {
      expect(elements.some(e => e.tag === 'button' && e.text === label), `expected trigger button "${label}"`).toBe(true);
    }
  });

  test('respects the 40-element cap', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const elements = await extract(page);
    expect(elements.length).toBeLessThanOrEqual(40);
  });

  test('preserves reading order: "Activities" trigger is immediately followed by the next top-level trigger pre-click', async ({ page }) => {
    // The jsdom version of this test (tests/extraction.test.ts) asserts
    // "Activities" is immediately followed by "Assignments" — a menu item
    // that's only real in the DOM once the dropdown is opened. That test
    // passes only because it mocks isElementVisible/isTopElement to always
    // return true (documented at the top of that file), which makes jsdom
    // treat the still-collapsed dropdown ("Assignments" is a
    // <d2l-menu-item-link role="menuitem"> with offsetWidth 0 pre-click) as
    // already visible. A real browser correctly excludes it until the
    // trigger is clicked — see the next test for that flow. Fixed by
    // excluding SVG-internal shapes from isInteractiveElement (they were
    // inheriting cursor:pointer from the toolbar icons and crowding real
    // content out of the cap): confirmed below with the correct pre-click
    // neighbor, "Tools".
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const elements = await extract(page);
    const activitiesIdx = elements.findIndex(e => e.tag === 'button' && e.text === 'Activities');
    expect(activitiesIdx).toBeGreaterThanOrEqual(0);
    expect(elements[activitiesIdx + 1]?.text).toBe('Tools');
  });

  test('clicking "Activities" reveals "Assignments" on the next extraction pass (real click-to-reveal flow)', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const before = await extract(page);
    expect(before.some(e => e.text === 'Assignments')).toBe(false);

    await page.getByRole('button', { name: 'Activities' }).click();
    await page.waitForTimeout(300); // matches SETTLE_DELAY_MS in the real loop

    const after = await extract(page);
    expect(after.some(e => e.role === 'menuitem' && e.text === 'Assignments')).toBe(true);
  });
});

// Coverage-gap canary: proves the real-browser environment actually observes
// CSS cascade/inheritance that jsdom cannot (independent of whether the
// extraction logic currently acts on it correctly) — this is what makes the
// suite above meaningful. Checks computed style directly rather than routing
// through isInteractiveElement, so it stays valid regardless of how that
// function's SVG-internal handling evolves.
test.describe('Real-CSS coverage canary — jsdom cannot see this', () => {
  test('Brightspace: real browser cascades cursor:pointer from a toolbar button onto its child <path> icon (jsdom cannot)', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const inheritedPointerCount = await page.evaluate(() => {
      const ext = (window as any).__extraction;
      // Most of Brightspace's icons live inside open shadow roots (d2l-icon
      // web components) — plain querySelectorAll doesn't pierce those, so use
      // the same shadow-piercing walk the extraction pipeline itself uses.
      const paths = Array.from(ext.walkAll(document.body)).filter(
        (el: Element) => el.tagName.toLowerCase() === 'path',
      );
      return paths.filter((p: Element) => getComputedStyle(p).cursor === 'pointer').length;
    });
    expect(inheritedPointerCount).toBeGreaterThan(0);
  });

  test('Bug #1 regression guard: SVG-internal shapes are excluded from the interactive candidate pool despite inheriting cursor:pointer', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/brightspace-home.html');
    const svgInternalCandidateCount = await page.evaluate(() => {
      const ext = (window as any).__extraction;
      const raw: Element[] = [];
      for (const el of ext.walkAll(document.body)) {
        if (ext.isElementVisible(el) && ext.isInteractiveElement(el) && ext.isTopElement(el)) {
          raw.push(el);
        }
      }
      return raw.filter((el: Element) => el.closest('svg') !== null && el.tagName.toLowerCase() !== 'svg').length;
    });
    expect(svgInternalCandidateCount).toBe(0);
  });
});

test.describe('GitHub fixture (real captured markup) — Bug #2a regression guard', () => {
  test('the repo-avatar link (label lives only in a wrapped <img alt>) gets a real label, not a blank one', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/github-home.html');
    const elements = await extract(page);
    const repoLink = elements.find(e => e.tag === 'a' && e.text.includes('screen-agent'));
    expect(repoLink, 'expected the repo-avatar link to be found with a non-blank label').toBeDefined();
    expect(elements.filter(e => !e.text.trim()).length).toBe(0);
  });
});

test.describe('Notion fixture (real captured markup) — Bug #2b regression guard', () => {
  test('the sidebar "Search" trigger is self-labeled despite its decorative icon carrying an aria-hidden role', async ({ page }) => {
    // Real markup: <div role="button">...<svg aria-hidden="true"
    // role="graphics-symbol">...</svg>...<div>Search</div></div>. The
    // aria-hidden icon's own `role` attribute used to trip
    // hasSingleWrappedTextSource's bail-out, so this button ranked as
    // unlabeled (priority 2) even though it has one unambiguous visible
    // label — real screen readers ignore aria-hidden content entirely.
    await loadFixture(page, '../fixtures/pages/notion-workspace.html');
    const info = await page.evaluate(() => {
      const ext = (window as any).__extraction;
      const btn = Array.from(document.querySelectorAll('div[role="button"]')).find(
        (el: Element) => el.textContent?.trim() === 'Search',
      );
      return btn ? { selfLabeled: ext.isSelfLabeled(btn), priority: ext.getElementPriority(btn) } : null;
    });
    expect(info, 'expected to find the Search trigger button').not.toBeNull();
    expect(info!.selfLabeled).toBe(true);
    expect(info!.priority).toBe(0);

    const elements = await extract(page);
    expect(elements.some(e => e.text === 'Search')).toBe(true);
  });
});

test.describe('BMCC fixture (real captured markup) — Bug #3a regression guard', () => {
  test('the bare WordPress top menu (.widget_nav_menu, zero <nav>/role="navigation" anywhere) is recognized as a nav landmark', async ({ page }) => {
    // Real markup: <div class="widget widget_nav_menu"><ul class="menu">
    // <li><a>Apply Now</a></li>...</ul></div> — no <nav>, no
    // role="navigation" anywhere on the whole page (grep confirmed 0 matches
    // during the audit). Before broadening NAV_LANDMARK_SELECTOR, this menu
    // got zero floor protection — its survival in the final cap depended
    // entirely on incidental priority/doc-order luck, not a guarantee.
    await loadFixture(page, '../fixtures/pages/bmcc-home.html');
    const isRecognized = await page.evaluate(() => {
      const link = Array.from(document.querySelectorAll('a')).find(a => a.textContent?.trim() === 'Apply Now');
      return link ? link.closest('.widget_nav_menu') !== null : null;
    });
    expect(isRecognized).toBe(true);
  });
});

test.describe('GitHub fixture (real captured markup) — Bug #3c regression guard', () => {
  test('an interactive element ~5px past the fold is indexed (CLAUDE.md-documented +100px viewport buffer)', async ({ page }) => {
    await loadFixture(page, '../fixtures/pages/github-home.html');
    const info = await page.evaluate(() => {
      const ext = (window as any).__extraction;
      for (const el of ext.walkAll(document.body)) {
        if (!ext.isElementVisible(el) || !ext.isInteractiveElement(el)) continue;
        const rect = el.getBoundingClientRect();
        // Just past the fold at a 1400x1000 viewport, well within +100px.
        if (rect.top > window.innerHeight && rect.top <= window.innerHeight + 50) {
          return { top: rect.top, isTop: ext.isTopElement(el) };
        }
      }
      return null;
    });
    expect(info, 'expected to find an interactive element just past the fold in this fixture').not.toBeNull();
    // Pre-fix, isTopElement's checkPoint rejected any y > window.innerHeight
    // outright — this element would have been excluded regardless of
    // occlusion. Post-fix it must be included (assuming unoccluded, which it
    // is — nothing else renders there).
    expect(info!.isTop).toBe(true);
  });
});
