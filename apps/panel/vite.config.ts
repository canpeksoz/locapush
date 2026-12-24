import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The e2e suite runs two dev servers of this package at once (`e2e/playwright.config.ts`, one
  // per UI default since the M7 cutover); each gets its own dependency-optimiser cache so neither
  // rewrites files the other is serving. Unset, this is Vite's default.
  cacheDir: process.env.TMS_VITE_CACHE_DIR ?? 'node_modules/.vite',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
