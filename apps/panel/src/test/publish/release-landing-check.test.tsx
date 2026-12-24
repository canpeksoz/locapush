/**
 * The check runs itself, asks the right callable, and prints a verdict.
 *
 * SEPARATE FROM THE SCREEN'S HARNESS on purpose: that harness returns ONE mocked callable for every
 * name, which is exactly what must not be assumed here — the whole point of this component is that
 * it reaches a DIFFERENT function from the one that just failed. So the mock below answers by name,
 * and the first assertion is the name.
 */

import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ServingReport } from '@locapush/shared';

const callables = new Map<string, Mock>();
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => {
    const existing = callables.get(name);
    if (existing !== undefined) return existing;
    // A mock created on demand answers something VALID rather than `undefined`: a bare `vi.fn()`
    // returns undefined and the component would fail on `.then`, which would test the mock.
    const created = vi.fn().mockResolvedValue({
      data: {
        manifestUrl:
          'https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles/bundles/p1/manifest.json',
        controlOk: true,
        state: 'published',
        problems: [],
        version: 11,
      },
    });
    callables.set(name, created);
    return created;
  },
}));

const { ReleaseLandingCheck, SERVING_CALLABLE } =
  await import('@/routes/publish/ReleaseLandingCheck');

function report(overrides: Partial<ServingReport> = {}): ServingReport {
  return {
    manifestUrl:
      'https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles/bundles/p1/manifest.json',
    controlOk: true,
    state: 'published',
    problems: [],
    version: 12,
    ...overrides,
  };
}

function mount(recordedVersion: number, attempt = 1) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ReleaseLandingCheck
        functions={{} as never}
        projectId="p1"
        recordedVersion={recordedVersion}
        attempt={attempt}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  callables.clear();
});

describe('the check a failed release runs on its own', () => {
  it('asks checkServing for this project, without being pressed', async () => {
    mount(11);
    await waitFor(() => {
      expect(callables.get(SERVING_CALLABLE)).toBeDefined();
    });
    expect(SERVING_CALLABLE).toBe('checkServing');
    expect(callables.get(SERVING_CALLABLE)).toHaveBeenCalledWith({ projectId: 'p1' });
  });

  it('says it is asking while the answer is outstanding', () => {
    mount(11);
    expect(screen.getByText(/Asking the bundle URL/)).toBeInTheDocument();
  });

  it('prints the definitive answer when the apps are still on the old version', async () => {
    callables.set(SERVING_CALLABLE, vi.fn().mockResolvedValue({ data: report({ version: 11 }) }));
    mount(11);
    expect(await screen.findByText(/Nothing landed/)).toBeInTheDocument();
    expect(screen.getByText(/safe to try again/)).toBeInTheDocument();
  });

  it('prints the finding when the bundle is live and the panel has no record of it', async () => {
    callables.set(SERVING_CALLABLE, vi.fn().mockResolvedValue({ data: report({ version: 12 }) }));
    mount(11);
    expect(await screen.findByText(/It DID land/)).toBeInTheDocument();
    expect(screen.getByText(/Do not publish again/)).toBeInTheDocument();
  });

  it('reports the verifier failing as the verifier failing, not as the release failing', async () => {
    // The distinction the old wording could not make: this sentence is about the CHECK, and it
    // still refuses to claim anything about the release.
    callables.set(
      SERVING_CALLABLE,
      vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('internal'), { code: 'functions/internal' })),
    );
    mount(11);
    expect(await screen.findByText(/could not be established/)).toBeInTheDocument();
    expect(screen.getByText(/the serving check itself failed/)).toBeInTheDocument();
  });
});
