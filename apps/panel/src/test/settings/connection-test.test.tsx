/**
 * The connection test, and the four answers it has to keep apart.
 *
 * THE ONE THAT MATTERS MOST IS THE LAST. `checkServing` is not deployed yet, so today every press
 * of this button hits a callable that does not exist. If that were reported as a serving failure,
 * it would send somebody to check an IAM binding that is perfectly fine — the failure mode of a
 * diagnostic is sending you to the wrong place, and it is worse than no diagnostic.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServingReport } from '@locapush/shared';
import { ConnectionTest } from '@/routes/settings/ConnectionTest';

const mocks = vi.hoisted(() => ({ httpsCallable: vi.fn() }));
vi.mock('firebase/functions', () => ({ httpsCallable: mocks.httpsCallable }));

/** The callable's answer, or its refusal. */
function answers(result: ServingReport | Error) {
  mocks.httpsCallable.mockImplementation(
    () => () =>
      result instanceof Error ? Promise.reject(result) : Promise.resolve({ data: result }),
  );
}

function callableError(code: string): Error {
  return Object.assign(new Error(`callable failed: ${code}`), { code });
}

const BASE: ServingReport = {
  manifestUrl:
    'https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles/bundles/p1/manifest.json',
  controlOk: true,
  state: 'not-published',
  problems: [],
};

function renderTest() {
  return render(<ConnectionTest functions={{} as never} projectId="p1" />);
}

beforeEach(() => {
  mocks.httpsCallable.mockReset();
});

describe('the connection test', () => {
  it('says what it tests and what it cannot, before it is pressed', () => {
    renderTest();
    // On the card, not in a tooltip: a tooltip is not something anybody reads before deciding.
    expect(screen.getByText(/It tests our serving side, not your app/)).toBeInTheDocument();
    expect(screen.getByText(/An app does not report to us/)).toBeInTheDocument();
  });

  it('calls nothing published a normal state, and says why that proves the address', async () => {
    answers(BASE);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTest();

    await user.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(await screen.findByText(/Nothing published for this project yet/)).toBeInTheDocument();
    // The reasoning, not just the verdict: NoSuchKey is positive evidence, NoSuchBucket is not.
    expect(screen.getByText(/NoSuchKey rather than NoSuchBucket/)).toBeInTheDocument();
  });

  it('reports a serving bundle with its numbers', async () => {
    answers({
      ...BASE,
      state: 'published',
      version: 12,
      localeCount: 55,
      totalBytes: 120_400,
      publishedAt: '2026-09-14T10:00:00Z',
      verified: { path: '12/en.json', hash: 'cafe0001', stringCount: 184, wireBytes: 1841 },
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTest();

    await user.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(
      await screen.findByText(/Serving: v12 · 55 locales · 120,400 bytes/),
    ).toBeInTheDocument();
    expect(screen.getByText(/hash-verified \(cafe0001\).*184 strings/)).toBeInTheDocument();
  });

  it('turns a missing IAM binding into the thing somebody has to go and fix', async () => {
    answers({
      ...BASE,
      state: 'problem',
      problems: [{ kind: 'forbidden', url: BASE.manifestUrl, status: 403 }],
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTest();

    await user.click(screen.getByRole('button', { name: 'Test connection' }));

    const message = await screen.findByText(/allUsers/);
    expect(message).toHaveTextContent('legacyObjectReader');
    // The distinction that sends people to the right file: this is IAM, not storage.rules.
    expect(message).toHaveTextContent('not from storage.rules');
  });

  it('refuses to read anything when the discriminator is broken', async () => {
    // A bucket that cannot exist answering anything but NoSuchBucket means a wrong bucket and an
    // unpublished project are the same 404. The report must say so instead of reporting through it.
    answers({ ...BASE, controlOk: false });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTest();

    await user.click(screen.getByRole('button', { name: 'Test connection' }));

    expect(await screen.findByText(/Everything below is unreadable/)).toBeInTheDocument();
  });

  it('does NOT report an undeployed callable as a serving failure', async () => {
    answers(callableError('functions/not-found'));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderTest();

    await user.click(screen.getByRole('button', { name: 'Test connection' }));

    const note = await screen.findByText(/is not deployed yet, so nothing was measured/);
    expect(note).toHaveTextContent('This is not a serving failure');
    // And it points at the thing that works today without a deploy, with the id filled in.
    expect(note).toHaveTextContent('TMS_PROJECT_ID=p1 pnpm check:bundles');
    // Nothing about buckets or bindings, which is the wrong place to send somebody.
    expect(screen.queryByText(/allUsers/)).toBeNull();
    expect(screen.queryByText(/NoSuchBucket/)).toBeNull();
  });
});
