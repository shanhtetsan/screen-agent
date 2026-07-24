import { defineConfig } from 'vitest/config';

// jsdom is kept deliberately for this suite: it's fast and deterministic for
// pure DOM-structure logic (dedup, priority ranking, cap behavior). But jsdom
// never fetches external stylesheets and doesn't reliably cascade/inherit
// CSS, so anything whose correctness depends on computed style (e.g.
// isInteractiveElement's `cursor: pointer` inheritance check in
// src/content/extraction/domTree.ts) is structurally invisible here no matter
// how many fixtures are added. That class of test lives instead in
// e2e/tests/extraction-real-browser.spec.ts, run via `npm run test:e2e`
// against real Chromium so real CSS cascade applies.
export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['tests/**/*.test.ts'],
    environmentOptions: {
      jsdom: {
        url: 'http://localhost/',
      },
    },
  },
});
