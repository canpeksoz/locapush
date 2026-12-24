/**
 * Shared fixtures and the render helper for the v2 shell tests (lane A).
 *
 * Each test file still declares its own `vi.mock` calls (they are hoisted per file); this module
 * only builds the tree: the old app's QueryClient + auth context + router around `V2App`, exactly
 * how `App.tsx` mounts it when the flag is on.
 */

import { useState, type ReactNode } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import type { ResolvedTheme } from '@/theme/theme';
import V2App from '@/v2/App';
import { USER } from './fixtures';

export { LOOP, USER, COBALT, projectDoc } from './fixtures';

export function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    user: USER as unknown as AuthValue['user'],
    status: 'signed-in',
    message: null,
    signIn: async () => {},
    signOut: async () => {},
    ...overrides,
  };
}

/** Prints where the router is, for redirect assertions. */
function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location" hidden>
      {location.pathname + location.search}
    </output>
  );
}

let setAuthFromTest: ((value: AuthValue) => void) | null = null;

function AuthHarness({ initial, children }: { initial: AuthValue; children: ReactNode }) {
  const [value, setValue] = useState(initial);
  setAuthFromTest = setValue;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export interface RenderV2Options {
  auth?: AuthValue;
  theme?: ResolvedTheme;
  state?: unknown;
}

export interface RenderV2Result extends RenderResult {
  client: QueryClient;
  setAuth: (value: AuthValue) => void;
  location: () => string;
}

export function renderV2(path: string, options: RenderV2Options = {}): RenderV2Result {
  window.localStorage.setItem('tms_theme', options.theme ?? 'light');
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={client}>
      <AuthHarness initial={options.auth ?? authValue()}>
        <MemoryRouter
          initialEntries={[
            {
              pathname: path.split('?')[0]!,
              search: path.includes('?') ? `?${path.split('?')[1]}` : '',
              state: options.state,
            },
          ]}
        >
          <V2App />
          <LocationProbe />
        </MemoryRouter>
      </AuthHarness>
    </QueryClientProvider>,
  );
  return {
    ...result,
    client,
    setAuth: (value) => setAuthFromTest?.(value),
    location: () => result.getByTestId('location').textContent ?? '',
  };
}
