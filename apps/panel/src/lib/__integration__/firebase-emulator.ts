/**
 * The panel's Firebase handles, pointed at a real pair of emulators.
 *
 * WHY THIS FILE EXISTS. `src/lib/firebase.ts` is not importable from a test: it
 * reads its config from `import.meta.env` (Vite-only) and it hard-codes the
 * emulator ports 9099/8080, which is exactly where the dev server's emulators
 * live. So this module builds the same handles from the same packages, against
 * whichever ports the emulators actually came up on.
 *
 * WHAT CHANGED (M3, C4). This used to be an ALIAS TARGET: the integration vitest
 * config rewrote the specifier `@/lib/firebase` to point here, because nothing in
 * `src/lib/` would accept a database. Now `db` is the first argument of every
 * function in `lib/keys.ts`, `lib/projects.ts` and `lib/import/commit.ts`, so the
 * tests import those modules exactly as the browser does and pass {@link db} in.
 * This file is an ordinary test fixture again — a Firestore pointed somewhere
 * else — and nothing rewrites anybody's imports.
 *
 * WHERE THE PORTS COME FROM. `FIRESTORE_EMULATOR_HOST` and
 * `FIREBASE_AUTH_EMULATOR_HOST`, which `firebase emulators:exec` sets for the
 * command it runs, so the suite follows whatever ports the emulators actually
 * came up on. With nothing set it falls back to the ports `pnpm emulators`
 * uses, i.e. a dev machine's running pair.
 */

import { initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore';

export interface HostPort {
  host: string;
  port: number;
}

function parseHostPort(value: string | undefined, fallback: HostPort): HostPort {
  if (value === undefined || value === '') return fallback;
  // `emulators:exec` exports `127.0.0.1:8080`; a user may export `localhost:8080`.
  const withoutScheme = value.replace(/^https?:\/\//, '');
  const separator = withoutScheme.lastIndexOf(':');
  if (separator === -1) return { host: withoutScheme, port: fallback.port };
  const port = Number.parseInt(withoutScheme.slice(separator + 1), 10);
  return {
    host: withoutScheme.slice(0, separator),
    port: Number.isNaN(port) ? fallback.port : port,
  };
}

export const FIRESTORE_EMULATOR = parseHostPort(process.env.FIRESTORE_EMULATOR_HOST, {
  host: '127.0.0.1',
  port: 8080,
});

export const AUTH_EMULATOR = parseHostPort(process.env.FIREBASE_AUTH_EMULATOR_HOST, {
  host: '127.0.0.1',
  port: 9099,
});

/**
 * The project id has to be the one the emulators were started with, because
 * `singleProjectMode` is on in the repo's `firebase.json`: a second project id
 * is not silently sharded off, it is refused. `emulators:exec --project X` sets
 * `GCLOUD_PROJECT`, and the fallback is the id in `.firebaserc`, which is what a
 * bare `pnpm emulators` runs under.
 */
export const PROJECT_ID =
  process.env.TMS_IT_PROJECT_ID ??
  process.env.GCLOUD_PROJECT ??
  process.env.FIREBASE_PROJECT ??
  'demo-locapush';

/** Any non-empty string is a valid API key against the Auth emulator. */
export const API_KEY = 'fake-api-key-for-the-emulator';

/**
 * One extra app per signed-in identity: `Auth` holds a single current user, so
 * two identities cannot share an app. The primary app below is the one whose
 * Firestore the tests hand to the panel's modules.
 */
export function createEmulatorApp(name: string): {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
} {
  const app = initializeApp(
    { apiKey: API_KEY, projectId: PROJECT_ID, authDomain: `${PROJECT_ID}.firebaseapp.com` },
    name,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH_EMULATOR.host}:${String(AUTH_EMULATOR.port)}`, {
    disableWarnings: true,
  });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, FIRESTORE_EMULATOR.host, FIRESTORE_EMULATOR.port);
  return { app, auth, db };
}

const primary = createEmulatorApp('tms-integration-primary');

/**
 * The handles the suite hands to the panel's own functions. `storage` is
 * deliberately absent: nothing under `lib/` uses it, and adding a Storage handle
 * here would connect an emulator the suite does not need.
 */
export const app = primary.app;
export const auth = primary.auth;
export const db = primary.db;
