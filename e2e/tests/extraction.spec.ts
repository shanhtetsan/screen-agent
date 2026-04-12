import { test, expect } from '../fixtures/extension.js';
import { startFixtureServer } from '../fixture-server.js';
import http from 'http';
import fs from 'fs';

let server: http.Server;
test.beforeAll(async () => { server = await startFixtureServer(); });
test.afterAll(async () => { server?.close(); });

interface SiteSpec {
  name: string;
  url: string;
  authFile?: string;
  minItems: number;
  minNavItems: number;
}

const SITES: SiteSpec[] = [
  { name: 'usird', url: 'http://localhost:4000/usird-dashboard', minItems: 5, minNavItems: 3 },
  { name: 'github', url: 'http://localhost:4000/github-home', minItems: 15, minNavItems: 5 },
  { name: 'brightspace', url: 'http://localhost:4000/brightspace-home', minItems: 30, minNavItems: 20 },
   { name: 'bmcc',        url: 'http://localhost:4000/bmcc-home',        minItems: 10, minNavItems: 0  },
];

for (const site of SITES) {
  test(`extract: ${site.name}`, async ({ context, extensionId }, testInfo) => {
    // Load auth if available
    if (site.authFile) {
      try {
        const authData = JSON.parse(fs.readFileSync(
          new URL(`../auth/${site.authFile}`, import.meta.url).pathname, 'utf8'
        ));
        await context.addCookies(authData.cookies);
      } catch (e) { /* no auth file, skip */ }
    }

    // Navigate to site (domcontentloaded is enough for local HTML snapshots)
    const page = await context.newPage();
    await page.goto(site.url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500); // let content script inject at document_idle

    // Open side panel as a regular extension page
    const sidePanel = await context.newPage();
    await sidePanel.goto(`chrome-extension://${extensionId}/pages/sidepanel.html`);
    await sidePanel.waitForTimeout(500);

    // Bring the fixture page to the front so background.js tracks it as the active tab.
    // Playwright dispatches the click via CDP without re-activating the sidePanel tab,
    // so the fixture page stays "active" when extractFromPage() runs.
    await page.bringToFront();
    await page.waitForTimeout(300);

    // Opening the panel should auto-trigger analysis on the already-loaded page.
    await sidePanel.waitForFunction(
      () => (window as any).currentPageData != null,
      { timeout: 10_000 }
    ).catch(() => {}); // let assertions below report the failure if extraction stalled

    // Extract pageData from the side panel's window
    const pageData = await sidePanel.evaluate(() => (window as any).currentPageData);

    // Attach raw data to the report
    await testInfo.attach(`${site.name}-pageData.json`, {
      body: JSON.stringify(pageData, null, 2),
      contentType: 'application/json',
    });

    // Screenshot the side panel
    fs.mkdirSync('test-results/screenshots', { recursive: true });
    await sidePanel.screenshot({ path: `test-results/screenshots/${site.name}-panel.png`, fullPage: true });

    // === Assertions ===
    expect(pageData, 'pageData should exist').toBeTruthy();
    expect(pageData.interactiveElements?.length ?? 0, 'minimum item count').toBeGreaterThanOrEqual(site.minItems);

    const navItems = pageData.interactiveElements.filter((i: any) => i.landmark === 'navigation');
    expect(navItems.length, 'minimum nav item count').toBeGreaterThanOrEqual(site.minNavItems);

    // No back-navigation noise
    const noise = pageData.interactiveElements.filter((i: any) => /^Return to /i.test(i.text));
    expect(noise.length, 'no Return to noise').toBe(0);

    // No raw URLs as labels
    const rawUrls = pageData.interactiveElements.filter((i: any) => /^https?:\/\//.test(i.text));
    expect(rawUrls.length, 'no raw URL labels').toBe(0);

    // No duplicates by text+group
    const seen = new Set();
    const dupes = pageData.interactiveElements.filter((i: any) => {
      const key = `${i.text}::${i.group}`;
      if (seen.has(key)) return true;
      seen.add(key);
      return false;
    });
    expect(dupes.length, 'no duplicate text+group pairs').toBe(0);

    // Tier ratio
    const primary = pageData.interactiveElements.filter((i: any) => i.tier === 'primary').length;
    const ratio = primary / pageData.interactiveElements.length;
expect(ratio, 'at least 15% primary tier').toBeGreaterThanOrEqual(0.15);
  });
}
