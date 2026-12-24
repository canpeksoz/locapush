import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Tests that type into forms pass 5 s, Vitest's default, on a busy or small machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ['src/**/*.test.{ts,tsx}'],
    // The integration suite lives under src/ but needs real emulators and its
    // own config; collecting it here would make `pnpm test` report skips that
    // look like coverage.
    exclude: ['src/lib/__integration__/**'],
  },
});
