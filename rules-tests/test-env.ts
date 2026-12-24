import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';

/**
 * The tests use the *compat* flavour of the Firebase JS client SDK -- `db.doc(
 * path).get()` rather than `getDoc(doc(db, path))`. That is not nostalgia:
 * `RulesTestContext.firestore()` and `.storage()` hand back compat instances,
 * created by the copy of the SDK that @firebase/rules-unit-testing itself
 * loaded. Handing one of those to a separately imported modular `doc()` fails
 * with "Expected first argument to doc() to be ... FirebaseFirestore", because
 * the modular entry point resolves to a different module instance and its
 * `instanceof` check does not recognise the delegate. Calling methods on the
 * objects the test context gives us sidesteps that entirely, and needs no
 * `firebase` dependency at the repo root.
 */
export type CompatFirestore = ReturnType<RulesTestContext['firestore']>;

/** See {@link CompatFirestore}. */
export type CompatStorage = ReturnType<RulesTestContext['storage']>;

/** Demo project id: it guarantees no request can ever reach a real backend. */
export const PROJECT_ID = 'demo-locapush';

/** The project every fixture below hangs off. */
export const PROJECT = 'p1';

const repoRoot = new URL('../', import.meta.url);

/**
 * A user of the test suite. `uid` is what lands in `request.auth.uid`, `email`
 * in `request.auth.token.email`.
 */
export interface TestUser {
  readonly uid: string;
  readonly email: string;
}

/** A member of PROJECT: domain email, verified, membership document seeded. */
export const MEMBER: TestUser = { uid: 'member-uid', email: 'member@locapush.com' };

/** Domain email, verified -- but no membership document in PROJECT. */
export const NON_MEMBER: TestUser = { uid: 'non-member-uid', email: 'stranger@locapush.com' };

/** Verified, but the address is not in the allowed domain at all. */
export const OUTSIDE_DOMAIN: TestUser = { uid: 'gmail-uid', email: 'someone@gmail.com' };

/**
 * The anchoring attack: a domain an attacker can own that merely *starts* with
 * the allowed one. A substring pattern like '.*@locapush[.]com' admits this.
 */
export const LOOKALIKE_DOMAIN: TestUser = {
  uid: 'evil-uid',
  email: 'evil@locapush.com.attacker.com',
};

/** Right domain, membership seeded -- but the email was never verified. */
export const UNVERIFIED: TestUser = { uid: 'unverified-uid', email: 'unverified@locapush.com' };

/**
 * Split a `host:port` emulator address. `emulators:exec` exports these
 * variables; the fallbacks match the ports in firebase.json, so a hand-started
 * emulator pair works too.
 */
function emulatorAddress(variable: string, fallback: string): { host: string; port: number } {
  const raw = process.env[variable] ?? fallback;
  const parts = raw.split(':');
  const port = Number(parts.pop());
  const host = parts.join(':');
  if (host === '' || !Number.isInteger(port)) {
    throw new Error(`Cannot parse ${variable}="${raw}" as host:port`);
  }
  return { host, port };
}

/** Boot a test environment with the real rule files loaded from disk. */
export function createTestEnvironment(): Promise<RulesTestEnvironment> {
  return initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(new URL('firestore.rules', repoRoot), 'utf8'),
      ...emulatorAddress('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8080'),
    },
    storage: {
      rules: readFileSync(new URL('storage.rules', repoRoot), 'utf8'),
      ...emulatorAddress('FIREBASE_STORAGE_EMULATOR_HOST', '127.0.0.1:9199'),
    },
  });
}

/** Firestore as seen by a signed-in user with a verified email address. */
export function firestoreAs(env: RulesTestEnvironment, user: TestUser): CompatFirestore {
  return env
    .authenticatedContext(user.uid, { email: user.email, email_verified: true })
    .firestore();
}

/** Firestore as seen by a signed-in user whose email was never verified. */
export function firestoreAsUnverified(env: RulesTestEnvironment, user: TestUser): CompatFirestore {
  return env
    .authenticatedContext(user.uid, { email: user.email, email_verified: false })
    .firestore();
}

/** Firestore as seen by a caller who is not signed in at all. */
export function firestoreAnonymous(env: RulesTestEnvironment): CompatFirestore {
  return env.unauthenticatedContext().firestore();
}

/** Storage as seen by a signed-in user with a verified email address. */
export function storageAs(env: RulesTestEnvironment, user: TestUser): CompatStorage {
  return env.authenticatedContext(user.uid, { email: user.email, email_verified: true }).storage();
}

/** Storage as seen by a caller who is not signed in at all -- a shipped app. */
export function storageAnonymous(env: RulesTestEnvironment): CompatStorage {
  return env.unauthenticatedContext().storage();
}

/**
 * Upload an object. `put()` returns an `UploadTask` rather than a plain
 * promise, so wrap it: `assertFails`/`assertSucceeds` want a promise.
 */
export async function upload(
  storage: CompatStorage,
  path: string,
  body: Uint8Array,
): Promise<void> {
  await storage.ref(path).put(body);
}
