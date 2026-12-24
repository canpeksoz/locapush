import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { ALLOWED_EMAIL_DOMAIN } from '@locapush/shared';
import { AuthProvider } from '@/auth/AuthProvider';
import { SignInScreen } from '@/routes/SignInScreen';

type AuthListener = (user: User | null) => void;

const authMocks = vi.hoisted(() => ({
  onAuthStateChanged: vi.fn<(auth: unknown, listener: (user: unknown) => void) => () => void>(),
  signInWithPopup: vi.fn<() => Promise<void>>(),
  signOut: vi.fn<() => Promise<void>>(),
}));

// No test may reach a real Firebase project or a running emulator: stubbing this
// module means `initializeApp` and the `connect*Emulator` calls never execute.
vi.mock('@/lib/firebase', () => ({
  app: {},
  auth: {},
  db: {},
  storage: {},
}));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {
    setCustomParameters() {
      // Not called since the `hd` hint was dropped; kept so the mock matches the real class.
    }
  },
  onAuthStateChanged: authMocks.onAuthStateChanged,
  signInWithPopup: authMocks.signInWithPopup,
  signOut: authMocks.signOut,
}));

// `example.com` is not hard-locked, so the provider asks `config/auth` (M7 fixes #1). Absent here:
// the hard lock alone, which is what these tests were written against.
vi.mock('firebase/firestore', () => ({
  doc: () => ({}),
  getDoc: () => Promise.resolve({ exists: () => false, get: () => undefined }),
}));

// The same constant the rules are held to. It used to be
// `import.meta.env.VITE_ALLOWED_EMAIL_DOMAIN`, which meant this suite could pass
// against a domain `firestore.rules` does not enforce.
const allowedDomain = ALLOWED_EMAIL_DOMAIN;

let notify: AuthListener | null = null;

beforeEach(() => {
  notify = null;
  authMocks.onAuthStateChanged.mockReset();
  authMocks.signOut.mockReset();
  authMocks.signOut.mockResolvedValue(undefined);
  authMocks.onAuthStateChanged.mockImplementation((_auth, listener) => {
    notify = listener;
    return () => {
      notify = null;
    };
  });
});

function renderSignIn() {
  return render(
    <AuthProvider>
      <SignInScreen />
    </AuthProvider>,
  );
}

describe('sign-in', () => {
  it('reads the allowed domain out of @locapush/shared', () => {
    // Liveness control: every assertion below about the domain is vacuous if
    // this is empty, so fail loudly here instead of passing silently there.
    expect(allowedDomain).toBeTruthy();
  });

  it('renders a Sign in with Google button when nobody is signed in', () => {
    renderSignIn();
    act(() => {
      notify?.(null);
    });

    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeEnabled();
  });

  it('signs an account from another domain straight back out and names the allowed domain', async () => {
    renderSignIn();
    act(() => {
      notify?.(null);
    });

    const outsider = { email: 'someone@example.com', emailVerified: true } as unknown as User;
    await act(async () => {
      notify?.(outsider);
      await Promise.resolve();
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("someone@example.com can't sign in");
    // Company domains (2026-11-09): the refusal no longer tells registered-company people that
    // only the built-in domain may sign in; it sends them to their workspace owner.
    expect(alert).toHaveTextContent(
      "This Google account's company is not registered in Locapush. Ask your workspace owner.",
    );
    expect(alert).not.toHaveTextContent(`@${allowedDomain}`);
    expect(authMocks.signOut).toHaveBeenCalledTimes(1);

    // The follow-up `null` event must not wipe the explanation off the screen.
    await act(async () => {
      notify?.(null);
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent("can't sign in");
  });

  it('refuses an address that merely ENDS with the allowed domain', async () => {
    // The check used to be `endsWith('@locapush.com')`, which accepts this: the
    // local part swallows a second `@` and the address is not in the domain at
    // all. `firestore.rules` and the Functions always refused it — the panel is
    // now on the same anchored pattern, so the fast-fail and the enforcement
    // agree about the same addresses.
    renderSignIn();
    act(() => {
      notify?.(null);
    });

    const lookalike = {
      email: `someone@evil.example@${allowedDomain}`,
      emailVerified: true,
    } as unknown as User;
    await act(async () => {
      notify?.(lookalike);
      await Promise.resolve();
    });

    expect(screen.getByRole('alert')).toHaveTextContent("can't sign in");
    expect(authMocks.signOut).toHaveBeenCalledTimes(1);
  });
});
