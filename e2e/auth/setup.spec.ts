import { test } from '../fixtures/extension';

const SITES = [
  { name: 'brightspace', url: 'https://brightspace.cuny.edu' },
  { name: 'notion', url: 'https://notion.so/login' },
  { name: 'gdocs', url: 'https://docs.google.com' },
];

for (const site of SITES) {
  test(`capture auth: ${site.name}`, async ({ context }) => {
    const page = await context.newPage();
    await page.goto(site.url);
    console.log(`\n=== Log in to ${site.name} manually, then close this page ===\n`);
    await page.waitForEvent('close', { timeout: 0 });
    await context.storageState({ path: `e2e/auth/${site.name}.json` });
  });
}
