import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 60000,
  fullyParallel: false,  // extension tests can't run in parallel safely
  workers: 1,
  reporter: [
    ['html', { outputFolder: '../playwright-report' }],
    ['./reporter/data-report.ts'],
    ['list']
  ],
  use: {
    headless: false,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
