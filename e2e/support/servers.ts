/**
 * The two panel dev servers the e2e suite runs (M7 cutover, docs/DECISIONS.md "M7 cutover").
 *
 * - `PANEL_URL` (`TMS_E2E_PANEL_PORT`, default 5173): built with `VITE_UI_V2=true`, which is what
 *   production ships after the cutover. The redesign is at `/`, the old UI at `/legacy`.
 * - `OLD_DEFAULT_URL` (`TMS_E2E_PANEL_OLD_PORT`, default the panel port + 1): built with
 *   `VITE_UI_V2=false`, the rollback build. The old UI at `/`, exactly as before the cutover.
 *
 * Both values are set EXPLICITLY on each server (`playwright.config.ts`), never left to
 * `apps/panel/.env.development`, so the suite tests both defaults whatever that file says.
 */

export const PANEL_PORT = Number(process.env.TMS_E2E_PANEL_PORT ?? '5173');
export const OLD_DEFAULT_PORT = Number(
  process.env.TMS_E2E_PANEL_OLD_PORT ?? String(PANEL_PORT + 1),
);

export const PANEL_URL = `http://127.0.0.1:${String(PANEL_PORT)}`;
export const OLD_DEFAULT_URL = `http://127.0.0.1:${String(OLD_DEFAULT_PORT)}`;

/** Where the old UI lives on a build whose default is the redesign (`src/root-choice.ts`). */
export const LEGACY = '/legacy';

/**
 * The prefix a project's old-UI walk runs under: `metadata.base`, `''` (the old UI at the root, on
 * the rollback server) or `/legacy` (on the cutover server). Anything else is a config typo.
 */
export function uiBaseOf(metadata: unknown): '' | typeof LEGACY {
  const base = (metadata as { base?: unknown } | undefined)?.base ?? '';
  if (base !== '' && base !== LEGACY) {
    throw new Error(`metadata.base is ${JSON.stringify(base)}; it is '' or '${LEGACY}'.`);
  }
  return base;
}
