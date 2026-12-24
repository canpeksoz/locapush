import { createContext, useContext } from 'react';
import type { User } from 'firebase/auth';

export type AuthStatus = 'loading' | 'signed-out' | 'signed-in' | 'wrong-domain';

export interface AuthValue {
  /** The Firebase user, only ever set while `status` is `'signed-in'`. */
  user: User | null;
  status: AuthStatus;
  /** Message to show the user when `status` is `'wrong-domain'`. */
  message: string | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (value === null) {
    throw new Error('useAuth must be used inside an <AuthProvider>.');
  }
  return value;
}
