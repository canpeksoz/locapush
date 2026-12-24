import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { vi, type Mock } from 'vitest';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import { keysQueryKey, type KeyRecord } from '@/lib/keys';
import type { ResolvedTheme } from '@/theme/theme';
import { ToastProvider, UiRoot } from '@/ui';
import {
  BulkTranslateFlow,
  TranslationResultBar,
  useActiveTranslationRun,
} from '@/v2/pages/keys/translate';
import type { CredentialLookup } from '@/v2/pages/keys/translate/plan';
import { designKeys, PROJECT_ID, projectFixture, SELECTED, SHOWN } from './fixtures';

export interface FlowHarness {
  user: ReturnType<typeof userEvent.setup>;
  queryClient: QueryClient;
  onOpenChange: Mock;
  onReviewThem: Mock;
  /** Every query key invalidated so far. */
  invalidated: () => unknown[];
}

/** What Keys and the sidebar would read, rendered in the layout so it survives navigation. */
function HookProbe() {
  const state = useActiveTranslationRun(PROJECT_ID);
  return (
    <div>
      <span data-testid="running-count">{state.runningCount}</span>
      <span data-testid="just-translated">{state.justTranslated.size}</span>
      <span data-testid="dot-r4-tr">{state.isJustTranslated('r4', 'tr') ? 'yes' : 'no'}</span>
      <span data-testid="dot-r2-tr">{state.isJustTranslated('r2', 'tr') ? 'yes' : 'no'}</span>
    </div>
  );
}

/** Google is reachable (no key to check), DeepL and Claude have none: the deploy's real state. */
export const DEFAULT_CREDENTIALS: CredentialLookup = (engine) =>
  engine === 'google' ? 'unknown-here' : 'missing-secret';

const AUTH: AuthValue = {
  user: { uid: 'u1' } as AuthValue['user'],
  status: 'signed-in',
  message: null,
  signIn: () => Promise.resolve(),
  signOut: () => Promise.resolve(),
};

export function renderFlow(
  options: {
    open?: boolean;
    withBar?: boolean;
    theme?: ResolvedTheme;
    credentialState?: CredentialLookup;
    /** The loaded rows; default the artboard's. */
    keys?: KeyRecord[];
  } = {},
): FlowHarness {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(keysQueryKey(PROJECT_ID), options.keys ?? designKeys());
  queryClient.setQueryData(['project', PROJECT_ID], projectFixture());
  const invalidated: unknown[] = [];
  const original = queryClient.invalidateQueries.bind(queryClient);
  queryClient.invalidateQueries = (filters, options) => {
    invalidated.push(filters?.queryKey);
    return original(filters, options);
  };
  const onOpenChange = vi.fn();
  const onReviewThem = vi.fn();

  function KeysPage() {
    const [open, setOpen] = useState(options.open ?? true);
    return (
      <>
        <BulkTranslateFlow
          open={open}
          onOpenChange={(next) => {
            onOpenChange(next);
            setOpen(next);
          }}
          keyIds={SELECTED}
          locales={SHOWN}
          credentialState={options.credentialState ?? DEFAULT_CREDENTIALS}
        />
        {options.withBar === true && <TranslationResultBar onReviewThem={onReviewThem} />}
      </>
    );
  }

  function Layout() {
    return (
      <>
        <HookProbe />
        <Link to={`/w/operator/p/${PROJECT_ID}/releases`}>Go elsewhere</Link>
        <Outlet />
      </>
    );
  }

  render(
    <QueryClientProvider client={queryClient}>
      <AuthContext value={AUTH}>
        <UiRoot theme={options.theme ?? 'light'}>
          <ToastProvider>
            <MemoryRouter initialEntries={[`/w/operator/p/${PROJECT_ID}/keys`]}>
              <Routes>
                <Route path="/w/:ws/p/:project" element={<Layout />}>
                  <Route path="keys" element={<KeysPage />} />
                  <Route path="releases" element={<p>Releases</p>} />
                </Route>
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </UiRoot>
      </AuthContext>
    </QueryClientProvider>,
  );

  return {
    user: userEvent.setup(),
    queryClient,
    onOpenChange,
    onReviewThem,
    invalidated: () => invalidated,
  };
}
