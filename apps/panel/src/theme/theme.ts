/**
 * Theme preference for the redesigned UI.
 *
 * The user picks `light`, `dark` or `system`; the page only ever renders the
 * RESOLVED theme (`light` | `dark`), written to `<html data-theme>` and to each
 * v2 root. Keeping `system` out of the DOM means the CSS never needs a media
 * query to decide, and a test can read one attribute to know what is painted.
 */

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'tms_theme';
export const THEME_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system'];
const DARK_QUERY = '(prefers-color-scheme: dark)';

function isPreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEME_PREFERENCES as readonly string[]).includes(value);
}

/**
 * The stored preference, or `system` when nothing valid is stored. Storage can
 * throw (private mode, blocked site data), and a garbage value must not leak
 * into the DOM, so both fall back to `system`.
 */
export function readStoredTheme(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isPreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

/** Persist the preference. A storage failure only loses persistence, never the switch. */
export function writeStoredTheme(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Storage unavailable: the in-memory choice still applies for this session.
  }
}

/** Whether the OS asks for dark. jsdom and old browsers have no matchMedia: treat as light. */
export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'system') return prefersDark ? 'dark' : 'light';
  return preference;
}

/** Subscribe to OS theme changes. Returns the unsubscribe function. */
export function watchSystemTheme(onChange: (prefersDark: boolean) => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(DARK_QUERY);
  const listener = (event: MediaQueryListEvent) => onChange(event.matches);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
