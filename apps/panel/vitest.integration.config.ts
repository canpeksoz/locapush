import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * The integration project: the panel's own write paths, run against real
 * Firestore and Auth emulators with a real Auth token.
 *
 * Separate from `vitest.config.ts` on purpose. That project is jsdom, mocks
 * `firebase/firestore` in every file, and must stay fast and offline. This one
 * needs the network, a node environment and a much longer clock.
 *
 * THERE IS NO LONGER AN ALIAS HERE, AND ITS ABSENCE IS THE POINT. This config
 * used to redirect the specifier `@/lib/firebase` at a test-owned module,
 * because every function in `src/lib/` closed over a module-level `db` and
 * offered no way to pass one in — while `src/lib/firebase.ts` itself is
 * unimportable from a test (it reads `import.meta.env` and hard-codes the ports
 * the dev server's emulators own). The alias was a workaround for a production
 * module with no seam in it: it made the tests reach the code by rewriting the
 * import graph, which means they were never running quite the module the browser
 * runs.
 *
 * `lib/keys.ts`, `lib/projects.ts` and `lib/import/commit.ts` now take the
 * database as their first argument (M3 item C4), so the tests import those
 * modules unmodified and hand them the emulator-backed Firestore from
 * `src/lib/__integration__/firebase-emulator.ts`. The only resolution rule left
 * is the `@/` prefix, which is the same one `vitest.config.ts` and `vite.config.ts`
 * declare. If a `find: /^@\/lib\/firebase$/` entry ever reappears below, the
 * seam has regressed.
 */
export default defineConfig({
  // The root `pnpm test` runs vitest from the repo root; pin the root here so
  // `include` means the same thing wherever it is invoked from.
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['src/lib/__integration__/**/*.test.ts'],
    // Emulator round trips, rule compilation on the first request, and one test
    // that writes 251 keys and then re-writes them in two chunked batches.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // One emulator pair, shared state, and project documents that must not be
    // written while another file is counting them.
    fileParallelism: false,
    // One loud line, once, when the emulators are not there.
    globalSetup: ['./src/lib/__integration__/global-setup.ts'],
    // The marker the tests use to prove they are running under THIS config.
    // `vitest.config.ts` includes `src/**/*.test.ts`, so it also collects these
    // files; without the marker they would run in jsdom with no emulator and
    // fail the unit gate. See the FINDING about that include pattern.
    env: { TMS_PANEL_INTEGRATION: '1' },
  },
});
