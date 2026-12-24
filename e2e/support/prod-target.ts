/**
 * Where production is, and where the saved sign-in lives, read from the tree rather than typed.
 *
 * The panel URL is the default Hosting site of the default project: `.firebaserc` names the
 * project, and `firebase.json`'s `hosting.site` (`locapush`) names the site, served at
 * `https://{site}.web.app`. Without a `site` it falls back to the project's default site.
 *
 * Erasable TypeScript and no relative imports: `scripts/e2e-prod-login.mjs` imports this file
 * through Node 24's type stripping, while Playwright loads it as CommonJS. That is also why the
 * repository root is the working directory and not `import.meta.url`, which CommonJS refuses:
 * both `pnpm e2e:prod:login` and `pnpm test:e2e:prod` run from the root, and anything else is
 * refused below rather than resolving `local-auth/` somewhere unexpected.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const REPO_ROOT = process.cwd();
if (!existsSync(resolve(REPO_ROOT, '.firebaserc')) || !existsSync(resolve(REPO_ROOT, 'e2e'))) {
  throw new Error(`Run this from the repository root (the working directory is ${REPO_ROOT}).`);
}

/**
 * The saved session: the Firebase Auth IndexedDB of the panel's origin and nothing else. It holds a
 * refresh token, so it is gitignored (`local-auth/`), written 0600, and never leaves this machine.
 */
export const PROD_STATE_PATH = resolve(REPO_ROOT, 'local-auth', 'prod-state.json');

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, name), 'utf8')) as unknown;
}

export function productionPanelUrl(): string {
  const project = (readJson('.firebaserc') as { projects?: { default?: unknown } }).projects
    ?.default;
  if (typeof project !== 'string' || project === '') {
    throw new Error('.firebaserc names no default project.');
  }
  const hosting = (readJson('firebase.json') as { hosting?: { site?: unknown } }).hosting;
  const site = typeof hosting?.site === 'string' && hosting.site !== '' ? hosting.site : project;
  return `https://${site}.web.app`;
}

/** The only IndexedDB database the saved session keeps: Firebase Auth's. */
export const AUTH_DATABASE = 'firebaseLocalStorageDb';

interface SavedOrigin {
  origin: string;
  localStorage: unknown[];
  indexedDB?: { name: string }[];
}

interface SavedState {
  cookies: unknown[];
  origins: SavedOrigin[];
}

/**
 * Keep only what signing in needs: the panel origin's Auth database.
 *
 * Dropped on purpose: cookies (Google's own, not the panel's), localStorage (it carries the UI flag,
 * which each run sets for itself), and Firestore's IndexedDB. Firestore's cache carries the closed
 * tab's multi-tab lease (DECISIONS Lane F #9: the next tab idled 3.9 s) and, worse here, any write
 * still queued in it, which the next run would try to send.
 */
export function onlyAuth<T extends SavedState>(state: T, panelOrigin: string): T {
  return {
    ...state,
    cookies: [],
    origins: state.origins
      .filter((origin) => origin.origin === panelOrigin)
      .map((origin) => ({
        ...origin,
        localStorage: [],
        indexedDB: (origin.indexedDB ?? []).filter((db) => db.name === AUTH_DATABASE),
      })),
  };
}

/** How many signed-in users a saved state carries (0 means the file would sign nobody in). */
export function savedUsers(state: SavedState): number {
  let users = 0;
  for (const origin of state.origins) {
    for (const db of (origin.indexedDB ?? []) as {
      name: string;
      stores?: { records?: unknown[] }[];
    }[]) {
      if (db.name !== AUTH_DATABASE) continue;
      for (const store of db.stores ?? []) users += (store.records ?? []).length;
    }
  }
  return users;
}
