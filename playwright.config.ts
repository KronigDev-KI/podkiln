import { defineConfig } from '@playwright/test';
import { SERVERS, session } from './e2e/web/setup.ts';

/** Runs in the browser it finds in CI, and in your own Chrome elsewhere. */
const channel = process.env.CI ? {} : { channel: 'chrome' };
const server = (project: keyof typeof SERVERS) => ({
  baseURL: `http://127.0.0.1:${SERVERS[project].port}`,
  storageState: session(project),
});

export default defineConfig({
  testDir: 'e2e/web',
  globalSetup: './e2e/web/setup.ts',
  // Tests of one language share a machine and run one after the other.
  workers: 2,
  timeout: 30_000,
  // A made-up model takes four seconds to load.
  expect: { timeout: 15_000 },
  reporter: 'list',
  outputDir: '.superpowers/playwright',
  use: { ...channel },
  projects: [
    { name: 'de', use: { ...server('de'), locale: 'de-DE', viewport: { width: 1440, height: 900 } } },
    {
      name: 'en',
      use: {
        ...server('en'),
        locale: 'en-US',
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
});
