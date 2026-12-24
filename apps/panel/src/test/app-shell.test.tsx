import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import { AppShell } from '@/components/AppShell';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

const signOut = vi.fn<() => Promise<void>>();

function shell(user: { displayName?: string | null; email?: string | null }) {
  const value = {
    user,
    status: 'signed-in',
    message: null,
    signIn: async () => {},
    signOut,
  } as unknown as AuthValue;

  return render(
    <AuthContext.Provider value={value}>
      <MemoryRouter>
        <AppShell>
          <p>screen content</p>
        </AppShell>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  signOut.mockReset();
  signOut.mockResolvedValue(undefined);
});

describe('global shell', () => {
  it('shows the product mark and the signed-in account initials', () => {
    shell({ displayName: 'Cem Pekoz', email: 'cem@locapush.com' });

    // The `T` square is decorative (`aria-hidden`), so the mark's accessible name is just "Locapush".
    expect(screen.getByRole('link', { name: 'Locapush' })).toHaveAttribute('href', '/projects');
    expect(screen.getByRole('button', { name: 'Account' })).toHaveTextContent('CP');
    expect(screen.getByText('screen content')).toBeInTheDocument();
  });

  it('falls back to the email when Google gave us no display name', () => {
    shell({ displayName: null, email: 'cem@locapush.com' });
    expect(screen.getByRole('button', { name: 'Account' })).toHaveTextContent('CE');
  });

  it('keeps sign-out reachable from the avatar', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    shell({ displayName: 'Cem Pekoz', email: 'cem@locapush.com' });

    await user.click(screen.getByRole('button', { name: 'Account' }));

    const item = await screen.findByRole('menuitem', { name: 'Sign out' });
    // The account the menu names must be the account it would sign out.
    expect(screen.getByText('cem@locapush.com')).toBeInTheDocument();

    await user.click(item);
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
