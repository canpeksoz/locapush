import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  readStoredTheme,
  resolveTheme,
  systemPrefersDark,
  watchSystemTheme,
  writeStoredTheme,
  type ThemePreference,
} from './theme';
import { ThemeContext, type ThemeContextValue } from './theme-context';

/**
 * Owns the theme preference: reads `localStorage.tms_theme` once, follows the
 * OS while the preference is `system`, and writes the resolved theme to
 * `<html data-theme>`. Mounted only around the redesigned UI; the old UI has no
 * dark palette and never reads `data-theme`.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemePreference>(readStoredTheme);
  const [prefersDark, setPrefersDark] = useState(systemPrefersDark);

  useEffect(() => watchSystemTheme(setPrefersDark), []);

  const resolvedTheme = resolveTheme(theme, prefersDark);

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  // Leaving the redesigned UI must not leave a stale attribute behind.
  useEffect(
    () => () => {
      delete document.documentElement.dataset.theme;
    },
    [],
  );

  const setTheme = useCallback((next: ThemePreference) => {
    writeStoredTheme(next);
    setThemeState(next);
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme],
  );

  return <ThemeContext value={value}>{children}</ThemeContext>;
}
