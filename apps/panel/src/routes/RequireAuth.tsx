import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '@/auth/auth-context';

/** Keeps unauthenticated visitors off the app routes while auth is still resolving. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();

  if (status === 'loading') {
    return <p className="px-6 py-8 text-sm">Checking your session…</p>;
  }

  if (status !== 'signed-in') {
    return <Navigate to="/signin" replace />;
  }

  return <>{children}</>;
}
