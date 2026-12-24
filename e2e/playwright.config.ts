import { defineConfig, devices } from 'playwright/test';
import {
  LEGACY,
  OLD_DEFAULT_PORT,
  OLD_DEFAULT_URL,
  PANEL_PORT,
  PANEL_URL,
} from './support/servers';

/**
 * The e2e suite on the Firebase emulator suite: the golden path (brief section 7.3) in the old UI
 * at `/` and at `/legacy`, the redesign's specs, the cutover, the read-only walk and its guard.
 *
 * Do not run this file directly: `pnpm test:e2e` (`scripts/e2e.mjs`) starts the emulators, seeds
 * the Cobalt fixture, and exports the TMS_E2E_* variables read below. Run directly, there is no
 * emulator to talk to and `global-setup.ts` refuses with that sentence.
 *
 * `playwright/test` is the runner bundled in the `playwright` package the repo already pins
 * (1.63.0); `@playwright/test` would be a second copy of the same code, so it is not added.
 */

/** What both dev servers need to talk to this run's emulators. */
const EMULATOR_ENV = {
  VITE_FIREBASE_PROJECT_ID: process.env.GCLOUD_PROJECT ?? 'demo-locapush',
  VITE_EMULATOR_AUTH_PORT: process.env.TMS_E2E_AUTH_PORT ?? '',
  VITE_EMULATOR_FIRESTORE_PORT: process.env.TMS_E2E_FIRESTORE_PORT ?? '',
  VITE_EMULATOR_STORAGE_PORT: process.env.TMS_E2E_STORAGE_PORT ?? '',
  VITE_EMULATOR_FUNCTIONS_PORT: process.env.TMS_E2E_FUNCTIONS_PORT ?? '',
};

/** One panel dev server; `uiV2` is the build default it is started with, always explicit. */
function devServer(port: number, uiV2: 'true' | 'false', cacheDir: string) {
  return {
    // The dev server, because it is the only build that talks to emulators: a production build
    // has the emulator branch compiled out (apps/panel/.env.development).
    command: `pnpm --filter @locapush/panel exec vite --port ${String(port)} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${String(port)}`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...EMULATOR_ENV,
      // A process variable beats every .env file in Vite, so this, not .env.development, decides.
      VITE_UI_V2: uiV2,
      // Two servers of one package: separate dependency-optimiser caches, so neither rewrites the
      // other's `node_modules/.vite` while it is serving from it (apps/panel/vite.config.ts).
      TMS_VITE_CACHE_DIR: cacheDir,
    },
  };
}

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  globalSetup: './global-setup.ts',
  // One emulator suite, one seeded project, steps that build on each other: serial by design.
  fullyParallel: false,
  workers: 1,
  // Flaky tests are bugs (brief 7.1). A retry would hide one.
  retries: 0,
  forbidOnly: process.env.CI !== undefined,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  outputDir: '../test-results/e2e',
  reporter: process.env.CI !== undefined ? [['list'], ['github']] : [['list']],
  use: {
    baseURL: PANEL_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  projects: [
    // The OLD UI's golden path, as it ran before the cutover: at `/`, on the rollback server
    // (`VITE_UI_V2=false`). 390x844 is not a goal of the old UI (DECISIONS M0 #10).
    {
      name: 'desktop-1440',
      testMatch: 'golden-path.spec.ts',
      metadata: { base: '' },
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        baseURL: OLD_DEFAULT_URL,
      },
    },
    // The same golden path at `/legacy`, on the server whose default is the redesign: where the
    // old UI lives for two weeks after the cutover (brief section 5, M7). DECISIONS "M7 cutover".
    {
      name: 'legacy-1440',
      testMatch: 'golden-path.spec.ts',
      metadata: { base: LEGACY },
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    // The redesign at the brief's two viewports (7.1), with NOTHING in local storage: the build
    // default turns it on (`support/v2.ts` removes the opt-in key). Every v2 spec runs at 1440;
    // the ones that mean something on a phone run at 390 too. Lane F, docs/DECISIONS.md.
    {
      name: 'v2-1440',
      testMatch: 'v2-*.spec.ts',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'v2-390',
      testMatch: ['v2-golden-path.spec.ts', 'v2-bulk-translate.spec.ts', 'v2-pages.spec.ts'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } },
    },
    // The cutover itself: which UI each server's default and `/legacy` give, and the two links
    // between them.
    {
      name: 'cutover-1440',
      testMatch: 'cutover.spec.ts',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    // The production read-only walk (`pnpm test:e2e:prod`), rehearsed here against the seed on every
    // run so a drifted selector fails in CI first, and the write guard's own tests. "Prod read-only
    // e2e" in docs/DECISIONS.md. Both walks run on the cutover server, as production will be: the
    // old UI at `/legacy`, the redesign at `/`.
    {
      name: 'readonly-1440',
      testMatch: 'prod-readonly.spec.ts',
      metadata: { target: 'emulator', ui: 'old' },
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'readonly-v2-1440',
      testMatch: 'prod-readonly.spec.ts',
      metadata: { target: 'emulator', ui: 'v2' },
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    // The guard's live tests drive the old UI at `/`, so they run on the rollback server.
    {
      name: 'write-guard',
      testMatch: 'write-guard.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        baseURL: OLD_DEFAULT_URL,
      },
    },
  ],
  webServer: [
    devServer(PANEL_PORT, 'true', 'node_modules/.vite'),
    devServer(OLD_DEFAULT_PORT, 'false', 'node_modules/.vite-old-default'),
  ],
});
