import { createContext, useContext } from 'react';
import type { ResolvedTheme, ThemePreference } from './theme';

export interface ThemeContextValue {
  /** What the user chose. */
  theme: ThemePreference;
  /** What is painted: `system` resolved against the OS preference. */
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemePreference) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

/** The theme preference and its setter. Must be used under `ThemeProvider`. */
export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (value === null) {
    throw new Error('useTheme() must be used inside <ThemeProvider>.');
  }
  return value;
}

/** The resolved theme when a provider exists, otherwise null. For components that work without one. */
export function useOptionalResolvedTheme(): ResolvedTheme | null {
  return useContext(ThemeContext)?.resolvedTheme ?? null;
}
