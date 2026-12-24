/**
 * The shared harness for the integration suite: real emulators, real tokens.
 *
 * WHAT THIS SUITE IS FOR. The unit tests under `src/test/` mock
 * `firebase/firestore` outright, and `rules-tests/` exercises `firestore.rules`
 * with hand-written documents that no panel code produced. Between the two there
 * is a hole the width of the whole write layer: a write in `src/lib/` that the
 * rules reject passes every test in the repo. It has happened — a bulk
 * machine-translate action shipped writing `mtQueue` documents with 79 green
 * panel tests behind it, and against the emulator a member's write comes back
 * `403 false for 'create'`.
 *
 * So every test here runs a REAL function from `src/lib/`, or the exact write
 * that function performs, as a REAL signed-in `@locapush.com` member, against the
 * REAL rules, and then reads the documents back to say what landed.
 *
 * ISOLATION. No shared fixture, no `clearFirestore`: a dev server may be pointed
 * at the same emulator pair, and other work is in flight. Every test allocates
 * its own project id through {@link integrationProjectId} and never looks at
 * another test's data.
 */

import { deleteApp, type FirebaseApp } from 'firebase/app';
import {
  getIdTokenResult,
  GoogleAuthProvider,
  signInWithCredential,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  Timestamp,
  writeBatch,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import { beforeAll, beforeEach, expect, inject } from 'vitest';
import {
  createKeyState,
  DEFAULT_AUTO_RETRANSLATE_OUTDATED,
  DEFAULT_MT_MODEL,
  namespaceOf,
  NEVER_PUBLISHED_VERSION,
  type TranslationStatus,
} from '@locapush/shared';
import {
  auth as primaryAuth,
  createEmulatorApp,
  db as primaryDb,
  FIRESTORE_EMULATOR,
  PROJECT_ID,
} from './firebase-emulator';
import {
  announceSkip,
  announceWrongProject,
  probeEmulators,
  wrongProjectReason,
  type ProbeResult,
} from './probe';

export { primaryAuth, primaryDb, PROJECT_ID };
export { probeEmulators } from './probe';

/* -------------------------------------------------------------------------- */
/* Are the emulators there?                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Register the gate. Call it once at the top level of every test file.
 *
 * Where the answer comes from, in order:
 *
 *   1. `global-setup.ts`, which probed once before the run and announced the
 *      skip in one line. Reached through `inject`, the only channel that
 *      crosses from vitest's main process into a worker.
 *   2. Nothing provided means no global setup ran, which means this file was
 *      collected by the panel's UNIT project — a different skip, with its own
 *      reason, announced here because nothing else will.
 *
 * Each test is then skipped through vitest's own `ctx.skip(reason)`, so the
 * reason travels with the report and not only with the log.
 */
export function emulatorGate(): void {
  let gate: ProbeResult | undefined;

  beforeAll(async () => {
    const wrongProject = wrongProjectReason();
    if (wrongProject !== undefined) {
      announceWrongProject(wrongProject.reason);
      gate = wrongProject;
      return;
    }
    // Typed as possibly absent on purpose: `inject` returns nothing when no
    // global setup ran, which the declaration in `global-setup.ts` cannot say.
    const provided: ProbeResult | undefined = inject('tmsEmulatorProbe');
    if (provided !== undefined) {
      // The global setup already said it, once, before the run started.
      gate = provided;
      return;
    }
    gate = await probeEmulators();
    if (!gate.available) announceSkip(gate.reason);
  });

  beforeEach((context) => {
    const result = gate ?? { available: false, reason: 'the emulator gate did not run' };
    context.skip(!result.available, `emulators unavailable: ${result.reason}`);
  });
}

/* -------------------------------------------------------------------------- */
/* Identities                                                                 */
/* -------------------------------------------------------------------------- */

export interface Identity {
  /** The Google `sub` claim. NOT the Firestore uid — see {@link SignedIn}. */
  sub: string;
  email: string;
}

export interface SignedIn {
  /** `request.auth.uid` in the rules: the emulator's local id, not `sub`. */
  uid: string;
  email: string;
  auth: Auth;
  db: Firestore;
  user: User;
}

/**
 * Sign in for real, as a Google-provider identity.
 *
 * The Auth emulator accepts an unsigned JSON blob where a Google ID token would
 * go, and mints a session from its claims. This is the whole point of the file:
 * `@firebase/rules-unit-testing`'s `authenticatedContext` fabricates a token
 * object, whereas this goes through `signInWithCredential` and the emulator's
 * `accounts:signInWithIdp` endpoint, so the token the rules read is one the Auth
 * emulator issued. `email_verified` must be in the blob because
 * `firestore.rules` demands it.
 *
 * The uid is READ BACK rather than assumed: the emulator allocates its own local
 * id for a federated identity, and `memberUids` has to carry that, not `sub`.
 */
export async function signIn(auth: Auth, db: Firestore, identity: Identity): Promise<SignedIn> {
  const credential = GoogleAuthProvider.credential(
    JSON.stringify({ sub: identity.sub, email: identity.email, email_verified: true }),
  );
  const result = await signInWithCredential(auth, credential);
  return {
    uid: result.user.uid,
    email: identity.email,
    auth,
    db,
    user: result.user,
  };
}

/** The claims the rules actually read, straight off the issued token. */
export async function tokenClaims(signedIn: SignedIn): Promise<Record<string, unknown>> {
  const result = await getIdTokenResult(signedIn.user, true);
  return result.claims;
}

const extraApps: FirebaseApp[] = [];

/**
 * A second (or third) signed-in identity.
 *
 * `Auth` holds one current user per `FirebaseApp`, so a test that needs a member
 * AND a non-member at the same time needs two apps. The primary app is reserved
 * for the member, because that is the one the panel's modules see as `db`.
 */
export async function signInAsExtra(identity: Identity, label: string): Promise<SignedIn> {
  const client = createEmulatorApp(`tms-integration-${label}-${randomSuffix()}`);
  extraApps.push(client.app);
  return signIn(client.auth, client.db, identity);
}

export async function disposeExtraApps(): Promise<void> {
  await Promise.all(extraApps.splice(0).map((app) => deleteApp(app)));
}

/** A member of the domain, whose writes the rules should allow. */
export function memberIdentity(label: string): Identity {
  const suffix = randomSuffix();
  return { sub: `it-${label}-${suffix}`, email: `it.${label}.${suffix}@locapush.com` };
}

/** In the domain, but holding no membership document in the project under test. */
export function nonMemberIdentity(label: string): Identity {
  const suffix = randomSuffix();
  return { sub: `it-outsider-${label}-${suffix}`, email: `it.outsider.${suffix}@locapush.com` };
}

/** Outside the domain: `isDomainUser()` must refuse this identity everywhere. */
export function outOfDomainIdentity(label: string): Identity {
  const suffix = randomSuffix();
  return { sub: `it-gmail-${label}-${suffix}`, email: `someone.${suffix}@gmail.com` };
}

/* -------------------------------------------------------------------------- */
/* Ids and seeding                                                            */
/* -------------------------------------------------------------------------- */

export function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * A project id of this test's own, so nothing here can be broken by — or break —
 * the dev server's emulator data or another test running beside it.
 */
export function integrationProjectId(slug: string): string {
  return `integration-${slug}-${randomSuffix()}`;
}

export interface SeededProject {
  projectId: string;
  /** The workspace the project is filed under, and the seeding member is an admin of (Item 1). */
  workspaceId: string;
  sourceLocale: string;
  locales: string[];
}

/** A value `adminPatch` can write: what the fixtures need, nothing more. */
export type AdminValue =
  string | number | boolean | null | readonly string[] | { readonly [field: string]: AdminValue };

type RestValue =
  | { stringValue: string }
  | { integerValue: string }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { arrayValue: { values: RestValue[] } }
  | { mapValue: { fields: Record<string, RestValue> } };

function restValue(value: AdminValue): RestValue {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number') return { integerValue: String(value) };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (Array.isArray(value)) {
    return {
      arrayValue: { values: (value as readonly string[]).map((v) => ({ stringValue: v })) },
    };
  }
  return {
    mapValue: {
      fields: Object.fromEntries(
        Object.entries(value as { readonly [field: string]: AdminValue }).map(([k, v]) => [
          k,
          restValue(v),
        ]),
      ),
    },
  };
}

/**
 * Write fields on a document with rules BYPASSED (emulator only), merging like `update`.
 *
 * Workspace memberships are server-only in the rules (the bootstrap, `acceptInvites` and the
 * callables write them through the Admin SDK), so a client test cannot create one. The emulator's
 * REST API with the `Bearer owner` token is the Admin SDK's equivalent here.
 */
export async function adminPatch(path: string, fields: Record<string, AdminValue>): Promise<void> {
  const base = `http://${FIRESTORE_EMULATOR.host}:${String(FIRESTORE_EMULATOR.port)}`;
  const mask = Object.keys(fields)
    .map((name) => `updateMask.fieldPaths=${encodeURIComponent(name)}`)
    .join('&');
  const response = await fetch(
    `${base}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${path}?${mask}`,
    {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: Object.fromEntries(
          Object.entries(fields).map(([name, value]) => [name, restValue(value)]),
        ),
      }),
    },
  );
  if (!response.ok) throw new Error(`adminPatch ${path}: ${String(response.status)}`);
}

/**
 * Make `member` a member of workspace `ws` with `role` (rules bypassed, as the server does it):
 * the membership document and the workspace's `memberUids`, which move together.
 */
export async function addWorkspaceMember(
  ws: string,
  member: { uid: string; email: string },
  role: 'owner' | 'admin' | 'developer' | 'translator' | 'viewer',
  locales: readonly string[] = [],
  otherMemberUids: readonly string[] = [],
): Promise<void> {
  await adminPatch(`workspaces/${ws}/members/${member.uid}`, {
    role,
    locales,
    email: member.email,
  });
  await adminPatch(`workspaces/${ws}`, {
    name: ws,
    memberUids: [...otherMemberUids, member.uid],
  });
}

/**
 * A project to work in, at an id of the caller's choosing.
 *
 * This is deliberately NOT `createProject()`: that function allocates its own
 * auto-id, and a test that wants to be identifiable in a shared emulator needs
 * to name its project. It is the same PAIR of writes in the same single batch —
 * the project document with the creator inside `memberUids`, and the membership
 * document — so a rules change that breaks project bootstrap breaks every test
 * that seeds, not just the one that calls `createProject`.
 *
 * ITEM 1: first the member is made an ADMIN of a workspace of this project's own
 * (`ws-<projectId>`, server-side, see {@link addWorkspaceMember}), and the project
 * is created inside it: that membership is the only thing the rules read.
 */
export async function seedProject(
  member: SignedIn,
  slug: string,
  options: { sourceLocale?: string; locales?: string[]; projectId?: string } = {},
): Promise<SeededProject> {
  const projectId = options.projectId ?? integrationProjectId(slug);
  const sourceLocale = options.sourceLocale ?? 'en';
  const locales = options.locales ?? ['tr', 'de'];
  const workspaceId = `ws-${projectId}`;
  await addWorkspaceMember(workspaceId, member, 'admin');

  const batch = writeBatch(member.db);
  batch.set(doc(member.db, 'projects', projectId), {
    name: `Integration ${slug}`,
    platform: 'flutter',
    sourceLocale,
    locales,
    rtlLocales: [],
    memberUids: [member.uid],
    workspaceId,
    keyCount: 0,
    publishedVersion: NEVER_PUBLISHED_VERSION,
    draftDirty: false,
    autoRetranslateOutdated: DEFAULT_AUTO_RETRANSLATE_OUTDATED,
    mtModel: DEFAULT_MT_MODEL,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(member.db, 'projects', projectId, 'members', member.uid), {
    role: 'admin',
    email: member.email,
  });
  await batch.commit();

  return { projectId, workspaceId, sourceLocale, locales };
}

export interface SeedKeyInput {
  name: string;
  /** Defaults to `createKeyState`'s shape for the project's locales. */
  translations?: Record<string, string>;
  status?: Record<string, TranslationStatus>;
  /** Seeded old on purpose where a test needs to prove the field MOVED. */
  sourceUpdatedAt?: Timestamp;
}

/**
 * Keys in bulk, written as the member so the rules still get a vote.
 *
 * Used where a test needs a starting population rather than to test creation
 * itself — notably the 251 keys that carry `writeMarkReviewed` past its
 * 250-keys-per-batch chunk boundary, which would take 251 transactions to build
 * through `writeCreateKey`.
 */
export async function seedKeys(
  member: SignedIn,
  project: SeededProject,
  keys: readonly SeedKeyInput[],
  uid = member.uid,
): Promise<void> {
  const MAX = 500;
  for (let start = 0; start < keys.length; start += MAX) {
    const batch = writeBatch(member.db);
    for (const key of keys.slice(start, start + MAX)) {
      const state = createKeyState({
        sourceLocale: project.sourceLocale,
        locales: project.locales,
        sourceText: `Source of ${key.name}`,
      });
      batch.set(doc(member.db, 'projects', project.projectId, 'keys', key.name), {
        name: key.name,
        namespace: namespaceOf(key.name),
        description: '',
        tags: [],
        type: 'text',
        placeholders: [],
        translations: key.translations ?? state.translations,
        status: key.status ?? state.status,
        sourceUpdatedAt: key.sourceUpdatedAt ?? serverTimestamp(),
        updatedAt: serverTimestamp(),
        dirty: false,
        updatedBy: uid,
      });
    }
    await batch.commit();
  }
  await writeBatch(member.db)
    .update(doc(member.db, 'projects', project.projectId), { keyCount: keys.length })
    .commit();
}

/* -------------------------------------------------------------------------- */
/* Reading back                                                               */
/* -------------------------------------------------------------------------- */

export async function readDoc(db: Firestore, path: string[]): Promise<DocumentData | undefined> {
  const [first, ...rest] = path;
  if (first === undefined) throw new Error('readDoc needs a path.');
  const snapshot = await getDoc(doc(db, first, ...rest));
  return snapshot.exists() ? snapshot.data() : undefined;
}

export async function readCollection(
  db: Firestore,
  path: string[],
): Promise<{ id: string; data: DocumentData }[]> {
  const [first, ...rest] = path;
  if (first === undefined) throw new Error('readCollection needs a path.');
  const snapshot = await getDocs(collection(db, first, ...rest));
  return snapshot.docs.map((entry) => ({ id: entry.id, data: entry.data() }));
}

/* -------------------------------------------------------------------------- */
/* Refusals                                                                   */
/* -------------------------------------------------------------------------- */

export interface CapturedError {
  code: string;
  name: string;
  message: string;
}

/**
 * Run something that must be refused, and hand back the refusal.
 *
 * It fails loudly when the action SUCCEEDS, which is the direction that matters:
 * every deny test in this file is a claim about what the rules forbid, and a
 * deny test that passes because the write silently worked would be exactly the
 * false green this suite exists to remove.
 */
export async function expectRefused(action: () => Promise<unknown>): Promise<CapturedError> {
  try {
    await action();
  } catch (error) {
    const shaped = error as { code?: unknown; name?: unknown; message?: unknown };
    return {
      code: typeof shaped.code === 'string' ? shaped.code : '',
      name: typeof shaped.name === 'string' ? shaped.name : '',
      message: typeof shaped.message === 'string' ? shaped.message : String(error),
    };
  }
  throw new Error('Expected this to be refused, but it succeeded.');
}

/** The refusal a Firestore security rule produces, as opposed to any other error. */
export function expectPermissionDenied(error: CapturedError): void {
  expect(error.code, `expected a rules refusal, got: ${error.message}`).toBe('permission-denied');
}
