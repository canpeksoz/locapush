import { defineConfig, devices } from 'playwright/test';
import { productionPanelUrl } from './support/prod-target';

/**
 * `pnpm test:e2e:prod`: the read-only golden path against PRODUCTION (`prod-readonly.spec.ts`).
 *
 * Separate from `playwright.config.ts` on purpose: no `webServer` (the deployed panel is the
 * server), no emulator, no seed, and none of the emulator specs, which write. The only spec this
 * config can reach is the read-only one, and every request it makes passes the write guard.
 *
 * Needs the session `pnpm e2e:prod:login` saves (`local-auth/prod-state.json`); the spec says so
 * and stops when it is missing. See docs/E2E-PROD-READONLY.md.
 */
export default defineConfig({
  testDir: '.',
  testMatch: 'prod-readonly.spec.ts',
  globalSetup: './prod-global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: '../test-results/e2e-prod',
  reporter: [['list']],
  use: {
    baseURL: productionPanelUrl(),
    // No traces: a trace records request headers, and every request here carries a live ID token.
    trace: 'off',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  projects: [
    {
      name: 'prod-old-1440',
      metadata: { target: 'production', ui: 'old' },
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'prod-v2-1440',
      metadata: { target: 'production', ui: 'v2' },
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
});
