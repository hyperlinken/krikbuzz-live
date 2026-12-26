import { defineConfig, devices } from '@playwright/test';

const PORT = 3100;
const phone = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } };

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: '.local/e2e',
  // One live match serves every test, and two browsers at a time are enough for a laptop.
  fullyParallel: true,
  workers: 2,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    // An installed browser, so nothing has to be downloaded.
    channel: process.env.E2E_BROWSER ?? 'msedge',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'phone', testMatch: /phone|offline|layout|voice/, use: phone },
    {
      name: 'desktop',
      testMatch: /desktop/,
      use: { ...devices['Desktop Edge'], viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: 'node tests/e2e/server.ts',
    env: { E2E_PORT: String(PORT) },
    url: `http://localhost:${PORT}/api/ready`,
    timeout: 60_000,
  },
});
