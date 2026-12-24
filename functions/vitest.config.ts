import { defineConfig } from 'vitest/config';

/**
 * The unit project: pure functions, no emulator, no network, no clock.
 *
 * `test/__integration__/**` is excluded rather than left to fail. Those files
 * need a real Firestore emulator and have their own config; collected here they
 * would either error on every run or -- worse -- be written to skip themselves,
 * which reports success while measuring nothing.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // The default exclude list is replaced, not extended, so node_modules has to
    // be restated. `__integration__` anywhere under test/ belongs to the
    // integration project below, whichever lane owns it.
    exclude: ['**/node_modules/**', '**/dist/**', '**/__integration__/**'],
  },
});
