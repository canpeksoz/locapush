import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * The integration project: the machine-translation worker against a real
 * Firestore emulator and a fake Anthropic client.
 *
 * Run it through `firebase emulators:exec --only firestore`, which is what sets
 * `FIRESTORE_EMULATOR_HOST`. There is no skip path: the suite fails loudly when
 * the emulator is absent, because a suite that skips itself is indistinguishable
 * from a suite that passes.
 */
export default defineConfig({
  // The root `pnpm test` runs vitest from the repo root; pin the root here so
  // `include` means the same thing wherever it is invoked from.
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    environment: 'node',
    include: ['test/**/__integration__/**/*.test.ts'],
    // Emulator round trips, and one test that runs the whole worker five times.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // One emulator, shared state, one project document being counted.
    fileParallelism: false,
  },
});
