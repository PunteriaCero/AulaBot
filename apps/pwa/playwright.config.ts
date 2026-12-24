import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // En CI el build (incluido el firmware de todos los chips) se hace en un paso previo.
    command: process.env.PLAYWRIGHT_SKIP_BUILD ? 'pnpm preview' : 'pnpm build && pnpm preview',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: { VITE_CLARITY_PROJECT_ID: 'playwright-test-project' },
  },
});
