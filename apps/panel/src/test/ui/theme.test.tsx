import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readStoredTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  writeStoredTheme,
  type ThemePreference,
} from '@/theme/theme';
import { useTheme } from '@/theme/theme-context';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { UiRoot } from '@/ui/root';

/** A controllable `prefers-color-scheme: dark` media query. */
function mockSystemTheme(initialDark: boolean) {
  let dark = initialDark;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return query === '(prefers-color-scheme: dark)' ? dark : false;
      },
      media: query,
      addEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) =>
        listeners.delete(fn),
    })),
  );
  return {
    set(nextDark: boolean) {
      dark = nextDark;
      act(() => {
        for (const fn of listeners) fn({ matches: nextDark } as MediaQueryListEvent);
      });
    },
    listenerCount: () => listeners.size,
  };
}

function ThemeSwitcher() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  return (
    <div>
      <p>
        preference {theme}, painted {resolvedTheme}
      </p>
      {(['light', 'dark', 'system'] as ThemePreference[]).map((option) => (
        <button key={option} type="button" onClick={() => setTheme(option)}>
          {option}
        </button>
      ))}
      <UiRoot data-testid="root">content</UiRoot>
    </div>
  );
}

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
});

describe('theme preference storage', () => {
  it('defaults to system when nothing is stored', () => {
    expect(readStoredTheme()).toBe('system');
  });

  it('reads a stored preference', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    expect(readStoredTheme()).toBe('dark');
  });

  it('ignores a garbage value instead of painting it', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'purple');
    expect(readStoredTheme()).toBe('system');
  });

  it('survives storage that throws on read and on write', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(readStoredTheme()).toBe('system');
    expect(() => writeStoredTheme('dark')).not.toThrow();
  });

  it('resolves system against the OS and leaves explicit choices alone', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('ThemeProvider', () => {
  it('follows the system by default, on <html> and on the v2 root', () => {
    mockSystemTheme(true);
    render(
      <ThemeProvider>
        <ThemeSwitcher />
      </ThemeProvider>,
    );
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(screen.getByTestId('root')).toHaveAttribute('data-theme', 'dark');
    expect(screen.getByText('preference system, painted dark')).toBeInTheDocument();
  });

  it('tracks a live OS change while the preference is system, and unsubscribes on unmount', () => {
    const system = mockSystemTheme(false);
    const { unmount } = render(
      <ThemeProvider>
        <ThemeSwitcher />
      </ThemeProvider>,
    );
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    system.set(true);
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(system.listenerCount()).toBe(1);
    unmount();
    expect(system.listenerCount()).toBe(0);
    // Leaving the redesigned UI leaves no stale attribute on the old one.
    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });

  it('persists an override to localStorage.tms_theme and paints it over the system', async () => {
    const user = userEvent.setup();
    mockSystemTheme(true);
    render(
      <ThemeProvider>
        <ThemeSwitcher />
      </ThemeProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'light' }));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(screen.getByTestId('root')).toHaveAttribute('data-theme', 'light');

    await user.click(screen.getByRole('button', { name: 'system' }));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('starts from the stored override on the next visit', () => {
    mockSystemTheme(false);
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    render(
      <ThemeProvider>
        <ThemeSwitcher />
      </ThemeProvider>,
    );
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('works without matchMedia (treated as light)', () => {
    vi.stubGlobal('matchMedia', undefined);
    render(
      <ThemeProvider>
        <ThemeSwitcher />
      </ThemeProvider>,
    );
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('refuses useTheme() outside a provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useTheme())).toThrow(/ThemeProvider/);
  });
});

describe('UiRoot', () => {
  it('is light without a provider, and a forced theme wins over the provider', () => {
    mockSystemTheme(true);
    const { rerender } = render(<UiRoot data-testid="root" />);
    expect(screen.getByTestId('root')).toHaveAttribute('data-theme', 'light');
    expect(screen.getByTestId('root')).toHaveAttribute('data-ui', 'v2');
    rerender(
      <ThemeProvider>
        <UiRoot data-testid="root" theme="light" />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('root')).toHaveAttribute('data-theme', 'light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });
});
