/**
 * Which UI a page load gets (Milestone 7 cutover, docs/DECISIONS.md "M7 cutover").
 *
 * Three answers, decided ONCE per page load from the address and the flag:
 *
 * - `legacy`: the path is `/legacy` or below it. The old route table renders inside
 *   `<BrowserRouter basename="/legacy">`, WHATEVER the flag says, so the old UI stays reachable for
 *   the two weeks the brief gives it (section 5, M7 step 1) and in a rollback build too.
 * - `v2`: anywhere else, flag on. The production build ships with the flag on
 *   (`apps/panel/.env.production`).
 * - `old`: anywhere else, flag off. The old UI at the root, exactly as before the cutover: what a
 *   rollback build (`VITE_UI_V2=false`) serves.
 *
 * The match is exact and case-sensitive: `/legacy` and `/legacy/...` only, so `/legacyx` is not the
 * old UI. Firebase Hosting rewrites every path to `index.html`, so no hosting change is needed.
 */

/** The prefix the old UI lives under once the redesign is the default. */
export const LEGACY_BASENAME = '/legacy';

export type RootChoice = 'legacy' | 'v2' | 'old';

/** Whether a browser pathname is the old UI's address space. */
export function isLegacyPath(pathname: string): boolean {
  return pathname === LEGACY_BASENAME || pathname.startsWith(`${LEGACY_BASENAME}/`);
}

/** The UI for a page load at `pathname` with the flag at `v2`. */
export function chooseRoot(pathname: string, v2: boolean): RootChoice {
  if (isLegacyPath(pathname)) return 'legacy';
  return v2 ? 'v2' : 'old';
}

/** A redesigned project page's last segment(s) to the old UI's tab. Unlisted pages open Keys. */
const OLD_TAB_FOR: Record<string, string> = {
  keys: 'keys',
  releases: 'publish',
  'import-export': 'import',
  integrations: 'docs',
  settings: 'settings',
};

/**
 * Where "Old interface" in the redesign goes: the old UI's page for the page you are on.
 *
 * `/w/:ws/p/:project/<page>` opens `/legacy/p/:project/<old tab>` (Overview and Focus mode open
 * Keys, the old UI has neither). Every other page opens the old project list.
 */
export function legacyHref(pathname: string): string {
  const match = /^\/w\/[^/]+\/p\/([^/]+)(?:\/([^/]+))?/.exec(pathname);
  if (match === null) return `${LEGACY_BASENAME}/projects`;
  const project = match[1] ?? '';
  const page = match[2];
  const tab = page === undefined ? 'keys' : (OLD_TAB_FOR[page] ?? 'keys');
  return `${LEGACY_BASENAME}/p/${project}/${tab}`;
}

/**
 * Where "New interface" in the old UI goes: the same path outside `/legacy`.
 *
 * `routerPathname` is the old router's own path (basename already stripped, e.g. `/p/x/publish`).
 * The redesign redirects every old path to its own page (`v2/routes.tsx`: `/projects` to Home,
 * `/p/:id/<tab>` to the matching page), so the address needs no translating here.
 */
export function newInterfaceHref(routerPathname: string, search = ''): string {
  return `${routerPathname === '' ? '/' : routerPathname}${search}`;
}
