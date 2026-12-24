import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Scope the run to this directory. The root `test:rules` script runs vitest
  // from the repo root, and without this the default include pattern would
  // sweep up every other workspace package's tests.
  root: fileURLToPath(new URL('.', import.meta.url)),
  // `rules-tests` is deliberately not a workspace package, so `@locapush/shared`
  // cannot be resolved through node_modules. The membership tests have to run
  // the very helpers the app runs, so the specifier is aliased straight at the
  // package's source entry point; `rules-tests/tsconfig.json` carries the
  // matching `paths` entry so the typecheck agrees with the runtime.
  resolve: {
    alias: {
      '@locapush/shared': fileURLToPath(
        new URL('../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['**/*.test.ts'],
    // Emulator round trips, plus rule compilation on the first request.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // One shared pair of emulators: keep files from clearing each other's data.
    fileParallelism: false,
  },
});
