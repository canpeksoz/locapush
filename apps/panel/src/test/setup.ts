import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Vitest runs with `globals: false`, so Testing Library's automatic teardown
// never registers itself. Do it by hand or the DOM leaks between tests.
afterEach(() => {
  cleanup();
});
