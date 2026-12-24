/**
 * The panel's sign-in allow-list: the hard lock OR `config/auth` (DECISIONS "Item 1: membership"
 * #6, "M7 fixes" #1).
 *
 * Every refusal below is paired with an admission that differs from it in ONE input, so a check
 * that refused everybody (or admitted everybody) turns at least one of each pair red.
 */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import { ALLOWED_EMAIL_DOMAIN, AUTH_CONFIG_DOC_PATH } from '@locapush/shared';
import { AuthProvider } from '@/auth/AuthProvider';
import { useAuth } from '@/auth/auth-context';
import { decideWithoutConfig, fetchAllowedDomains, isAllowedAccountFor } from '@/auth/allow-list';

type AuthListener = (user: User | null) => void;

interface FakeSnapshot {
  exists: () => boolean;
  get: (field: string) => unknown;
}

const mocks = vi.hoisted(() => ({
  onAuthStateChanged: vi.fn<(auth: unknown, listener: (user: unknown) => void) => () => void>(),
  signOut: vi.fn<() => Promise<void>>(),
  doc: vi.fn<(db: unknown, path: string) => { path: string }>(),
  getDoc: vi.fn<(ref: { path: string }) => Promise<FakeSnapshot>>(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {} }));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {
    setCustomParameters() {
      // Not read here.
    }
  },
  onAuthStateChanged: mocks.onAuthStateChanged,
  signInWithPopup: vi.fn(),
  signOut: mocks.signOut,
}));

vi.mock('firebase/firestore', () => ({ doc: mocks.doc, getDoc: mocks.getDoc }));

const CONFIGURED = 'harbor.studio';

function configWith(domains: unknown): FakeSnapshot {
  return { exists: () => true, get: (field) => (field === 'allowedDomains' ? domains : undefined) };
}
const ABSENT: FakeSnapshot = { exists: () => false, get: () => undefined };

function account(email: string, emailVerified = true): User {
  return { email, emailVerified } as unknown as User;
}

let notify: AuthListener | null = null;

beforeEach(() => {
  notify = null;
  mocks.onAuthStateChanged.mockReset();
  mocks.onAuthStateChanged.mockImplementation((_auth, listener) => {
    notify = listener;
    return () => {
      notify = null;
    };
  });
  mocks.signOut.mockReset();
  mocks.signOut.mockResolvedValue(undefined);
  mocks.doc.mockReset();
  mocks.doc.mockImplementation((_db, path) => ({ path }));
  mocks.getDoc.mockReset();
  mocks.getDoc.mockResolvedValue(configWith([CONFIGURED]));
});

/* -------------------------------------------------------------------------------------------- */
/* The decision, without React                                                                  */
/* -------------------------------------------------------------------------------------------- */

describe('decideWithoutConfig', () => {
  it('admits a verified hard-locked address without asking for the list', () => {
    expect(decideWithoutConfig({ email: `cem@${ALLOWED_EMAIL_DOMAIN}`, emailVerified: true })).toBe(
      'allow',
    );
  });

  it('refuses the same address unverified (paired with the admission above)', () => {
    expect(
      decideWithoutConfig({ email: `cem@${ALLOWED_EMAIL_DOMAIN}`, emailVerified: false }),
    ).toBe('deny');
    expect(decideWithoutConfig({ email: `x@${CONFIGURED}`, emailVerified: false })).toBe('deny');
  });

  it('asks the list for any other verified, well-formed address', () => {
    expect(decideWithoutConfig({ email: `x@${CONFIGURED}`, emailVerified: true })).toBe(
      'ask-config',
    );
    expect(decideWithoutConfig({ email: 'x@gmail.com', emailVerified: true })).toBe('ask-config');
  });

  it('refuses an address no list could admit: no @, two @, empty local part, no email', () => {
    for (const email of [CONFIGURED, `a@b@${CONFIGURED}`, `@${CONFIGURED}`, '']) {
      expect(decideWithoutConfig({ email, emailVerified: true })).toBe('deny');
    }
    expect(decideWithoutConfig({ email: null, emailVerified: true })).toBe('deny');
  });
});

describe('isAllowedAccountFor', () => {
  const domains = [ALLOWED_EMAIL_DOMAIN, CONFIGURED];

  it('admits a listed domain, case-insensitively, and refuses an unlisted one', () => {
    expect(isAllowedAccountFor({ email: `x@${CONFIGURED}`, emailVerified: true }, domains)).toBe(
      true,
    );
    expect(isAllowedAccountFor({ email: 'X@HARBOR.STUDIO', emailVerified: true }, domains)).toBe(
      true,
    );
    expect(isAllowedAccountFor({ email: 'x@other.example', emailVerified: true }, domains)).toBe(
      false,
    );
  });

  it('refuses the lookalike and the double-@ even with the domain listed', () => {
    expect(
      isAllowedAccountFor({ email: `x@${CONFIGURED}.attacker.com`, emailVerified: true }, domains),
    ).toBe(false);
    expect(
      isAllowedAccountFor({ email: `a@evil.com@${CONFIGURED}`, emailVerified: true }, domains),
    ).toBe(false);
  });

  it('refuses a listed domain when the address is unverified', () => {
    expect(isAllowedAccountFor({ email: `x@${CONFIGURED}`, emailVerified: false }, domains)).toBe(
      false,
    );
  });
});

describe('fetchAllowedDomains', () => {
  const db = {} as Firestore;

  it('reads config/auth and returns the hard lock plus the well-formed entries', async () => {
    mocks.getDoc.mockResolvedValue(configWith([CONFIGURED, 'UPPER.CASE', 42, ' padded.co']));
    await expect(fetchAllowedDomains(db)).resolves.toEqual([ALLOWED_EMAIL_DOMAIN, CONFIGURED]);
    expect(mocks.doc).toHaveBeenCalledWith(db, AUTH_CONFIG_DOC_PATH);
  });

  it('returns the hard lock alone when the document is absent', async () => {
    mocks.getDoc.mockResolvedValue(ABSENT);
    await expect(fetchAllowedDomains(db)).resolves.toEqual([ALLOWED_EMAIL_DOMAIN]);
  });

  it('returns the hard lock alone when the read fails', async () => {
    mocks.getDoc.mockRejectedValue(new Error('permission-denied'));
    await expect(fetchAllowedDomains(db)).resolves.toEqual([ALLOWED_EMAIL_DOMAIN]);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* The provider                                                                                 */
/* -------------------------------------------------------------------------------------------- */

function Probe() {
  const { status, user, message } = useAuth();
  return (
    <div>
      <p data-testid="status">{status}</p>
      <p data-testid="user">{user?.email ?? ''}</p>
      {message !== null && <p role="alert">{message}</p>}
    </div>
  );
}

function renderProvider() {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  act(() => {
    notify?.(null);
  });
}

async function signInAs(user: User) {
  await act(async () => {
    notify?.(user);
    await Promise.resolve();
  });
}

describe('AuthProvider with config/auth', () => {
  it('keeps a configured-domain account signed in', async () => {
    renderProvider();
    await signInAs(account(`member@${CONFIGURED}`));

    expect(await screen.findByText('signed-in')).toBeInTheDocument();
    expect(screen.getByTestId('user')).toHaveTextContent(`member@${CONFIGURED}`);
    expect(mocks.getDoc).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('signs out a verified account whose domain the list does not name (paired control)', async () => {
    renderProvider();
    await signInAs(account('member@other.example'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "member@other.example can't sign in. This Google account's company is not registered in Locapush.",
    );
    expect(screen.getByTestId('status')).toHaveTextContent('wrong-domain');
    expect(mocks.getDoc).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('signs out a configured-domain account when config/auth is absent', async () => {
    mocks.getDoc.mockResolvedValue(ABSENT);
    renderProvider();
    await signInAs(account(`member@${CONFIGURED}`));

    expect(await screen.findByRole('alert')).toHaveTextContent("can't sign in");
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('reads a refused config/auth as "not admitted": the rules show it only to allowed accounts', async () => {
    mocks.getDoc.mockRejectedValue(
      Object.assign(new Error('refused'), { code: 'permission-denied' }),
    );
    renderProvider();
    await signInAs(account('member@other.example'));

    expect(await screen.findByRole('alert')).toHaveTextContent('company is not registered');
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('signs out a configured-domain account when config/auth cannot be read, saying why', async () => {
    mocks.getDoc.mockRejectedValue(new Error('unavailable'));
    renderProvider();
    await signInAs(account(`member@${CONFIGURED}`));

    // Not "your company isn't registered": nothing was decided about the company.
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't check your account");
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('keeps locapush.com signed in without reading config/auth, even when it cannot be read', async () => {
    mocks.getDoc.mockRejectedValue(new Error('permission-denied'));
    renderProvider();
    await signInAs(account(`cem@${ALLOWED_EMAIL_DOMAIN}`));

    expect(screen.getByTestId('status')).toHaveTextContent('signed-in');
    expect(mocks.getDoc).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('refuses an unverified configured-domain account without reading config/auth', async () => {
    renderProvider();
    await signInAs(account(`member@${CONFIGURED}`, false));

    // An unverified address is told to verify: registering its company would not help it.
    expect(screen.getByRole('alert')).toHaveTextContent(
      "can't sign in. Verify this Google account's email address",
    );
    expect(mocks.getDoc).not.toHaveBeenCalled();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('shows nobody as signed in while the list is being read', async () => {
    let answer: (snapshot: FakeSnapshot) => void = () => undefined;
    mocks.getDoc.mockReturnValue(
      new Promise<FakeSnapshot>((resolve) => {
        answer = resolve;
      }),
    );
    renderProvider();
    await signInAs(account(`member@${CONFIGURED}`));

    expect(screen.getByTestId('status')).toHaveTextContent('loading');
    expect(screen.getByTestId('user')).toBeEmptyDOMElement();

    await act(async () => {
      answer(configWith([CONFIGURED]));
      await Promise.resolve();
    });
    expect(await screen.findByText('signed-in')).toBeInTheDocument();
  });

  it('drops a list that answers after the account already signed out', async () => {
    let answer: (snapshot: FakeSnapshot) => void = () => undefined;
    mocks.getDoc.mockReturnValue(
      new Promise<FakeSnapshot>((resolve) => {
        answer = resolve;
      }),
    );
    renderProvider();
    await signInAs(account(`member@${CONFIGURED}`));
    act(() => {
      notify?.(null);
    });

    await act(async () => {
      answer(configWith([CONFIGURED]));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId('status')).toHaveTextContent('signed-out');
    expect(screen.getByTestId('user')).toBeEmptyDOMElement();
  });
});
