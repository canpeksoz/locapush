import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import {
  connectFirestoreEmulator,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentSingleTabManager,
  type Firestore,
} from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions } from 'firebase/functions';
import { connectStorageEmulator, getStorage } from 'firebase/storage';

const EMULATOR_HOST = '127.0.0.1';
const EMULATOR_PORTS = {
  auth: 9099,
  firestore: 8080,
  storage: 9199,
  functions: 5001,
} as const;

/**
 * One emulator port: the default above, unless the environment names another.
 *
 * WHY AN OVERRIDE EXISTS (M0 of the redesign). The e2e suite and a developer's `pnpm dev` may run
 * on the same machine at once, and two emulator suites cannot share 8080. `pnpm test:e2e` can
 * therefore start its emulators on another port block and tell the dev server it launches where
 * they are through `VITE_EMULATOR_<NAME>_PORT`. Unset — which is every developer and CI — the
 * defaults above are used unchanged. The literal map stays a literal on purpose:
 * `scripts/assert-production-build.mjs` looks for it (`auth:9099`) in the emitted bundle.
 */
function emulatorPort(name: keyof typeof EMULATOR_PORTS, override: string | undefined): number {
  const port = Number(override);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : EMULATOR_PORTS[name];
}

/**
 * The region every callable in this codebase is deployed to.
 *
 * IT MUST MATCH `FUNCTION_REGION` IN `functions/src/region.ts`, AND A MISMATCH
 * IS SILENT UNTIL A USER PRESSES SOMETHING. `getFunctions(app)` defaults to
 * `us-central1` and builds its URL from that, so a call to a function deployed
 * in `europe-west1` resolves to a host that answers 404 — nothing throws at
 * startup, no test that never invokes a callable notices, and the panel simply
 * reports every machine translation as failed. The two literals cannot be a
 * single import (the panel cannot import from `functions/`, which `firebase
 * deploy` uploads on its own), so `src/test/keys/functions-region.test.ts`
 * reads both files off disk and asserts they are equal — the same instrument
 * `packages/shared/test/allowed-domain.test.ts` uses on `firestore.rules`.
 */
export const FUNCTIONS_REGION = 'europe-west1';

/**
 * Configuration comes from `apps/panel/.env` through `import.meta.env`. A
 * Firebase web config is a public client identifier, not a secret — the real
 * access control is in `firestore.rules` and `storage.rules`.
 */
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

/** The twin of {@link EMULATORS_CONNECTED} below, and hoisted for the same reason. */
const FIRESTORE_STARTED = '__tmsPanelFirestoreStarted';
type FirestoreAwareGlobal = typeof globalThis & { [FIRESTORE_STARTED]?: true };

/**
 * Firestore, with its IndexedDB cache switched on.
 *
 * WHY. Measured in `docs/perf-keys-grid.md`: with the default (memory) cache,
 * every visit to the Keys tab refetched all 5,000 key documents — 1,221 ms to
 * the first painted row on the production build, every single load, because a
 * memory cache dies with the page. `persistentLocalCache` keeps the documents in
 * IndexedDB, so the second load resumes the query from a token and pays only for
 * what changed. The before/after is in that document, both numbers from one run.
 *
 * ONE TAB OWNS THE CACHE (`persistentSingleTabManager`), changed 2026-11-10. This used to be
 * `persistentMultipleTabManager`, argued and never measured: one cache and one watch stream
 * shared by every tab, so that a second tab would be as fast as the first. Measured in
 * production and then in `e2e/v2-invite-revoke.spec.ts`: with two tabs open, the tab that did
 * NOT hold the stream never saw a server-side delete. A revoked invite stayed listed as
 * pending, across reloads, until the other tab was closed. Being right in every tab matters
 * more than being fast in the second one, so the second tab's client now fails to take the
 * lease (`failed-precondition`), the SDK logs it and installs a memory cache, and that tab
 * reads from the server on its own stream: correct, and cold on every load. The first tab keeps
 * the IndexedDB cache and the load time measured in `docs/perf-keys-grid.md`.
 *
 * WHEN INDEXEDDB IS REFUSED, THE PANEL STILL STARTS. A private window, an
 * embedded webview, or a browser out of quota makes IndexedDB unusable. Nothing
 * here throws: the failure is asynchronous, and the SDK catches it itself —
 * `ensureOfflineComponents` in `@firebase/firestore` 4.17.1 logs
 * `Error using user provided cache. Falling back to memory cache: …` and
 * installs a memory cache instead, for any error that is not a DOMException with
 * an unrecognised code. The panel then behaves exactly as it did before this
 * change: correct, and cold on every load. That is measured, not assumed — see
 * `docs/perf-keys-grid.md`, "When IndexedDB is unavailable" — which is why there
 * is no availability probe and no try/catch wrapped around this call.
 */
function startFirestore(firebaseApp: FirebaseApp): Firestore {
  const globalWithFirestore = globalThis as FirestoreAwareGlobal;
  // `initializeFirestore` may be called once per app, and it refuses a second
  // call whose settings are not deep-equal to the first — which these are not,
  // because the cache factories build a fresh object every time. A hot reload
  // re-runs this module against the app already on the page, so the flag lives
  // on `globalThis` and not in module scope, for the same reason the emulator
  // flag below does: HMR discards module scope and keeps the page.
  if (globalWithFirestore[FIRESTORE_STARTED] === true) return getFirestore(firebaseApp);
  globalWithFirestore[FIRESTORE_STARTED] = true;
  return initializeFirestore(firebaseApp, {
    localCache: persistentLocalCache({ tabManager: persistentSingleTabManager({}) }),
  });
}

/*
 * THE APP'S SINGLETON HANDLES, AND THE ONLY PLACE THEY ARE BUILT.
 *
 * Nothing under `src/lib/` imports them: `keys.ts`, `projects.ts` and
 * `import/commit.ts` take a `Firestore` as their first argument, and the
 * components that call those functions import `db` from here and pass it in.
 * That is what lets the integration suite run those modules unchanged against
 * emulator handles of its own, instead of aliasing this specifier away in its
 * vitest config (M3, C4). This module is browser-only by construction —
 * `import.meta.env` is Vite's, and the ports below are the dev server's — so any
 * module that imports it inherits that constraint.
 *
 * Vite keeps modules alive across hot reloads and `initializeApp` throws on a
 * duplicate name, so `app` reuses one that is already on the page.
 */
export const app = getApps()[0] ?? initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = startFirestore(app);
export const storage = getStorage(app);
/**
 * The callables live in one region and the client has to say so — see
 * {@link FUNCTIONS_REGION}. Passing the region here rather than a custom domain
 * keeps the URL the SDK builds identical to the one `firebase deploy` prints.
 */
export const functions = getFunctions(app, FUNCTIONS_REGION);

/**
 * `connectFirestoreEmulator` and friends throw once the SDK has issued a real
 * request, and a hot reload re-runs this module against the same app instance.
 * A flag on `globalThis` (not module scope, which HMR discards) makes the
 * connect step run exactly once per page.
 */
const EMULATORS_CONNECTED = '__tmsPanelEmulatorsConnected';
type EmulatorAwareGlobal = typeof globalThis & { [EMULATORS_CONNECTED]?: true };
const globalWithFlag = globalThis as EmulatorAwareGlobal;

if (import.meta.env.VITE_USE_EMULATORS === '1' && globalWithFlag[EMULATORS_CONNECTED] !== true) {
  globalWithFlag[EMULATORS_CONNECTED] = true;

  connectAuthEmulator(
    auth,
    `http://${EMULATOR_HOST}:${String(emulatorPort('auth', import.meta.env.VITE_EMULATOR_AUTH_PORT))}`,
    {
      disableWarnings: true,
    },
  );
  connectFirestoreEmulator(
    db,
    EMULATOR_HOST,
    emulatorPort('firestore', import.meta.env.VITE_EMULATOR_FIRESTORE_PORT),
  );
  connectStorageEmulator(
    storage,
    EMULATOR_HOST,
    emulatorPort('storage', import.meta.env.VITE_EMULATOR_STORAGE_PORT),
  );
  // The Functions emulator serves every region on one port, so the region above
  // is ignored locally — which is exactly why a wrong region cannot be caught by
  // running against emulators, and why the region check is a file-to-file test.
  connectFunctionsEmulator(
    functions,
    EMULATOR_HOST,
    emulatorPort('functions', import.meta.env.VITE_EMULATOR_FUNCTIONS_PORT),
  );
}
