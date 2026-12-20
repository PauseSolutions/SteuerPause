import { defineConfig } from '@playwright/test';

/**
 * Ende-zu-Ende-Tests im echten Browser gegen den gebauten Server (eingebettete Datenbank in .e2e-data).
 *   npm run build && npm run test:e2e
 * Lokal ohne installierten Playwright-Browser: CHROMIUM_PATH=/pfad/zu/chromium npm run test:e2e
 */
const PORT = 4173;
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    viewport: { width: 1440, height: 900 },
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] } : {},
  },
  webServer: {
    command: `sh -c "rm -rf .e2e-data && PGLITE_DIR=.e2e-data PORT=${PORT} node server/dist/seed.js && STBVV_XML_IMPORT=off LOGIN_RATE_MAX=100000 PGLITE_DIR=.e2e-data PORT=${PORT} node server/dist/index.js"`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: 'ignore',
  },
});
