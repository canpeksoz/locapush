/**
 * Feature flags for the redesign (docs/TMS_REDESIGN_IMPLEMENTATION_BRIEF.md, section 2.3 and 4).
 *
 * ONE FLAG TODAY, `uiV2`, and it is read in two places on purpose:
 *
 * - `VITE_UI_V2=true` at BUILD time, which is how production turns the new UI on for everybody
 *   since the Milestone 7 cutover (`apps/panel/.env.production`; `VITE_UI_V2=false` in the shell
 *   builds the old default for a rollback). The old UI answers at `/legacy` whatever the
 *   flag says (`root-choice.ts`);
 * - `localStorage.tms_ui_v2` at RUN time (`'1'` or `'true'`), which is how one person turns it on in
 *   their own browser without a rebuild. {@link setUiV2} writes it.
 *
 * Either one is enough. There is deliberately no way for local storage to turn OFF a build that
 * ships the new UI by default: the runtime switch exists to try the new UI early, not to opt out
 * of it after cutover.
 *
 * STORAGE IS ALLOWED TO BE BROKEN. A private window, a locked-down webview or a full quota can make
 * `localStorage` throw on access rather than return null, and a flag read must never take the panel
 * down with it — so every access is wrapped and a failure reads as "off".
 */

/** The local-storage key the runtime toggle lives under. */
export const UI_V2_STORAGE_KEY = 'tms_ui_v2';

/** What the build said, as a boolean. Only the exact string `'true'` turns it on. */
function buildFlag(env: { readonly VITE_UI_V2?: string }): boolean {
  return env.VITE_UI_V2 === 'true';
}

/** What this browser said, or false when storage is unavailable. */
function storageFlag(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const value = storage?.getItem(UI_V2_STORAGE_KEY);
    return value === '1' || value === 'true';
  } catch {
    return false;
  }
}

/** The browser's storage, or null where there is none (or touching it throws). */
function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Whether the redesigned UI is on.
 *
 * The parameters exist for tests; the app calls it with none. `null` storage means "none".
 */
export function uiV2(
  env: { readonly VITE_UI_V2?: string } = import.meta.env,
  storage: Pick<Storage, 'getItem'> | null = browserStorage(),
): boolean {
  return buildFlag(env) || storageFlag(storage);
}

/**
 * Turn the redesigned UI on or off in THIS browser, at run time.
 *
 * `true` stores `'1'`; `false` removes the key, so the build default applies again. Returns whether
 * the write landed — false when storage refused it, so a caller (a dev menu, the console) can say
 * so instead of pretending.
 */
export function setUiV2(
  on: boolean,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null = browserStorage(),
): boolean {
  if (storage === null) return false;
  try {
    if (on) storage.setItem(UI_V2_STORAGE_KEY, '1');
    else storage.removeItem(UI_V2_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
