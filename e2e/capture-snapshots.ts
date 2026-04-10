import {chromium} from '@playwright/test';
import fs from 'fs';
// import { url } from 'inspector/promises';
// import path from 'path';

import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SITES = [
  { name: 'usird-dashboard', url: 'https://usird.org/v1/clientDashboard.php', requiresAuth: false },
  { name: 'github-home', url: 'https://github.com', requiresAuth: false },
{ name: 'brightspace-home', url: 'https://brightspace.cuny.edu/d2l/home/1112617', requiresAuth: true },
  { name: 'notion-workspace', url: 'https://www.notion.so', requiresAuth: true },
];

const OUT_DIR = path.resolve(__dirname, 'fixtures/pages');

async function main() {
    fs.mkdirSync(OUT_DIR, {recursive: true});
    const browser = await chromium.launch({headless: false});
    const context = await browser.newContext();
   
for (const site of SITES) {
  console.log(`\n=== ${site.name} ===`);
  const page = await context.newPage();
  await page.goto(site.url);
  
  if (site.requiresAuth) {
    console.log('Log in manually, then press Enter in this terminal...');
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    await new Promise<void>(resolve => {
      process.stdin.once('data', () => {
        process.stdin.pause();
        resolve();
      });
    });
  } else {
    await page.waitForLoadState('networkidle');
  }
  
  // Wait for any post-login lazy content
  await page.waitForTimeout(2000);
  
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  const outPath = path.join(OUT_DIR, `${site.name}.html`);
  fs.writeFileSync(outPath, html);
  console.log(`✓ Saved ${outPath} (${(html.length / 1024).toFixed(1)} KB)`);
  
  await page.close();
}
  
  await browser.close();
  console.log('\nDone. Snapshots saved to', OUT_DIR);
  process.exit(0);
}

main().catch(err => { console.error(err); process.exit(1); })


