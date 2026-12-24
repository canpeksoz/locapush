import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { auth, db } from '@/lib/firebase';
import { isPermissionDenied } from '@/lib/workspace-home';
import {
  decideWithoutConfig,
  readAllowedDomains,
  isAllowedAccountFor,
  refusalMessage,
} from './allow-list';
import { AuthContext, type AuthStatus, type AuthValue } from './auth-context';

/*
 * Whether a signed-in account is allowed to use the panel is decided in `./allow-list.ts`: the
 * hard lock (`locapush.com`, decided without a read) OR the configured allow-list in `config/auth`,
 * the same two clauses `isAllowedUser()` in `firestore.rules` and the callables apply.
 *
 * THIS IS A FAST-FAIL FOR HUMANS, NOT A SECURITY BOUNDARY. It exists so that someone who picks the
 * wrong Google account in the popup gets an immediate, readable explanation instead of an empty
 * screen full of permission-denied errors. The real enforcement lives in `firestore.rules` (and
 * `storage.rules`) and in the callables, which reject every read and write from a token outside
 * the allow-list — a client check can always be bypassed, a rule cannot.
 *
 * IT READS THE SAME CONSTANTS AS THE RULES DO. This used to be `VITE_ALLOWED_EMAIL_DOMAIN` from
 * `apps/panel/.env` and its own `endsWith` comparison — a looser test than the rules', since
 * `endsWith('@locapush.com')` accepts `a@evil.com@locapush.com` while the anchored pattern refuses
 * it. The hard lock and the configured-list comparison now both come from `@locapush/shared`. Until
 * 2026-11-09 the panel applied the hard lock ALONE and signed out every configured-domain member
 * the rules admit (DECISIONS "Item 1: membership" #6; "M7 fixes" records the change).
 */

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [message, setMessage] = useState<string | null>(null);

  // `onAuthStateChanged` fires a second time with `null` right after we reject
  // an account. Without this latch that second event would overwrite
  // `'wrong-domain'` with `'signed-out'` and the explanation would vanish
  // before anyone could read it.
  const rejected = useRef(false);

  // Every auth event takes a ticket. A `config/auth` read that answers after the account signed
  // out, or after another account signed in, belongs to an older ticket and is dropped.
  const ticket = useRef(0);

  useEffect(() => {
    const accept = (nextUser: User) => {
      rejected.current = false;
      setUser(nextUser);
      setStatus('signed-in');
      setMessage(null);
    };

    const reject = (nextUser: User, why: string = refusalMessage(nextUser)) => {
      rejected.current = true;
      setUser(null);
      setStatus('wrong-domain');
      // Company domains (2026-11-09): the sentence no longer names `locapush.com` alone, because
      // people at a registered company sign in too (`refusalMessage`).
      setMessage(why);
      void firebaseSignOut(auth);
    };

    return onAuthStateChanged(auth, (nextUser) => {
      ticket.current += 1;
      const mine = ticket.current;

      if (nextUser === null) {
        setUser(null);
        if (!rejected.current) {
          setStatus('signed-out');
          setMessage(null);
        }
        return;
      }

      // The hard lock, an unverified address and a malformed one are decided here, synchronously,
      // exactly as before: `locapush.com` never waits on (or depends on) `config/auth`.
      const quick = decideWithoutConfig(nextUser);
      if (quick === 'allow') {
        accept(nextUser);
        return;
      }
      if (quick === 'deny') {
        reject(nextUser);
        return;
      }

      // Any other verified address: ask the configured allow-list. Nobody is shown as signed in
      // until it answers; an unreadable document admits nobody and says why.
      setUser(null);
      setStatus('loading');
      setMessage(null);
      readAllowedDomains(db).then(
        (domains) => {
          if (mine !== ticket.current) return;
          if (isAllowedAccountFor(nextUser, domains)) accept(nextUser);
          else reject(nextUser);
        },
        (error: unknown) => {
          if (mine !== ticket.current) return;
          // The rules show the list only to the people it admits, so a refused read is a "no". Any
          // other failure is not: the hard lock alone would tell an allowed Gmail user on a bad
          // connection that their company is not registered.
          if (isPermissionDenied(error)) reject(nextUser);
          else
            reject(
              nextUser,
              "We couldn't check your account. Check your connection and sign in again.",
            );
        },
      );
    });
  }, []);

  const signIn = useCallback(async () => {
    rejected.current = false;
    setMessage(null);

    const provider = new GoogleAuthProvider();
    // No `hd` hint: it locked Google's chooser to the hard-locked domain, so configured-domain
    // accounts (config/auth) could not sign in at all. `./allow-list.ts` decides after sign-in.

    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      setStatus('signed-out');
      setMessage(signInErrorMessage(error));
    }
  }, []);

  const signOut = useCallback(async () => {
    rejected.current = false;
    setMessage(null);
    await firebaseSignOut(auth);
  }, []);

  const value = useMemo<AuthValue>(
    () => ({ user, status, message, signIn, signOut }),
    [user, status, message, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** What to say when Google's popup did not sign anyone in: nothing when the person closed it. */
function signInErrorMessage(error: unknown): string | null {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return null;
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.';
  }
  if (code === 'auth/network-request-failed') {
    return "We couldn't reach Google. Check your connection and try again.";
  }
  return 'Sign-in failed. Please try again.';
}
