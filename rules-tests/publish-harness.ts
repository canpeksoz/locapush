/**
 * The Admin-SDK side of the publish suite.
 *
 * WHY THIS LIVES IN `rules-tests/`. It is the only suite in the repo that runs
 * the Firestore AND Storage emulators together, which is exactly the pair a
 * publish needs, and it is already wired into `pnpm test:rules` and therefore
 * into `pnpm test`. Part of what the suite asserts is a rules claim as well: a
 * bundle this code just published must not be readable or writable by ANY
 * client out of the default bucket. (Until the 2026-09-11 bucket move the read
 * half of that claim was the opposite -- bundles were served publicly from here.
 * They are served from `__FIREBASE_PROJECT_ID__-bundles` now, under IAM, and `storage.rules`
 * is deny-all.) Proving that against a file a test hand-wrote (which is what
 * `storage.test.ts` does) is a weaker claim than proving it against a file
 * `publishProject` wrote.
 *
 * THE SUITE DOES NOT SKIP ITSELF. There is no probe and no `it.skipIf` here. It
 * runs under `firebase emulators:exec`, so the emulators are up by construction;
 * run without them, the Admin SDK fails loudly and the suite goes red. A suite
 * that skipped itself when the emulators were absent would be the fifth
 * instrument in this repo to report success while measuring nothing.
 *
 * IT REFUSES TO RUN AGAINST A REAL BACKEND. `assertEmulated()` is called before
 * anything is written. Without `FIRESTORE_EMULATOR_HOST` and
 * `FIREBASE_STORAGE_EMULATOR_HOST` the Admin SDK does not fall back to a local
 * emulator -- it reaches for Google Cloud with whatever credentials it can find,
 * and this file writes and reads bundle trees.
 */

import { randomUUID } from 'node:crypto';
import { initializeApp, type App } from 'firebase-admin/app';
import { Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import {
  DEFAULT_AUTO_RETRANSLATE_OUTDATED,
  DEFAULT_MT_MODEL,
  NEVER_PUBLISHED_VERSION,
  createKeyState,
  namespaceOf,
  type TranslationStatus,
} from '@locapush/shared';
import type { BundleBucket } from '../functions/src/publish/store';

/**
 * The bucket name is the project id, with no suffix, because that is what
 * `@firebase/rules-unit-testing` addresses: its `storage()` helper defaults to
 * `gs://${projectId}`. The rules assertions in `publish.test.ts` read the very
 * objects this Admin SDK wrote, so the two have to name the same bucket.
 */
export const TEST_PROJECT_ID = process.env.GCLOUD_PROJECT ?? 'demo-locapush';

/** Fail before writing anything if this process could reach a real backend. */
export function assertEmulated(): void {
  const missing = ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST'].filter(
    (name) => (process.env[name] ?? '') === '',
  );
  if (missing.length > 0) {
    throw new Error(
      `${missing.join(' and ')} not set. The Admin SDK would reach for real Google Cloud, ` +
        'and this suite writes bundle trees. Run it through ' +
        '`firebase emulators:exec --only firestore,storage --project demo-locapush`.',
    );
  }
}

let app: App | undefined;

function adminApp(): App {
  assertEmulated();
  app ??= initializeApp(
    { projectId: TEST_PROJECT_ID, storageBucket: TEST_PROJECT_ID },
    'tms-publish-tests',
  );
  return app;
}

export function adminDb(): Firestore {
  return getFirestore(adminApp());
}

export function adminBucket(): BundleBucket {
  return getStorage(adminApp()).bucket(TEST_PROJECT_ID);
}

/**
 * A project id of this run's own.
 *
 * No `clearFirestore` and no `clearStorage`: a dev server may be pointed at the
 * same emulator pair, `storage.test.ts` clears the whole bucket between its own
 * tests, and this suite's whole subject is that old version directories survive.
 */
export function testProjectId(slug: string): string {
  return `publish-${slug}-${randomUUID().slice(0, 8)}`;
}

export interface SeedProjectInput {
  projectId: string;
  sourceLocale?: string;
  locales?: string[];
  rtlLocales?: string[];
  memberUid: string;
  memberEmail?: string;
}

export interface SeededProject {
  projectId: string;
  sourceLocale: string;
  locales: string[];
}

/** A project document, its legacy membership, and the workspace membership the callables read. */
export async function seedProject(input: SeedProjectInput): Promise<SeededProject> {
  const db = adminDb();
  const sourceLocale = input.sourceLocale ?? 'en';
  const locales = input.locales ?? ['tr', 'de'];
  const now = Timestamp.now();
  const workspaceId = `ws-${input.projectId}`;

  await db.doc(`projects/${input.projectId}`).set({
    name: `Publish suite ${input.projectId}`,
    platform: 'flutter',
    sourceLocale,
    locales,
    rtlLocales: input.rtlLocales ?? [],
    memberUids: [input.memberUid],
    workspaceId,
    keyCount: 0,
    publishedVersion: NEVER_PUBLISHED_VERSION,
    draftDirty: false,
    autoRetranslateOutdated: DEFAULT_AUTO_RETRANSLATE_OUTDATED,
    mtModel: DEFAULT_MT_MODEL,
    createdAt: now,
    updatedAt: now,
  });
  await db.doc(`projects/${input.projectId}/members/${input.memberUid}`).set({
    role: 'admin',
    email: input.memberEmail ?? 'member@locapush.com',
  });
  // Item 1: the callables' check reads ONLY the workspace membership, so the member is an admin of
  // a workspace of this project's own, and the project is filed under it.
  await db
    .doc(`workspaces/${workspaceId}`)
    .set({ name: workspaceId, memberUids: [input.memberUid] });
  await db.doc(`workspaces/${workspaceId}/members/${input.memberUid}`).set({
    role: 'admin',
    locales: [],
    email: input.memberEmail ?? 'member@locapush.com',
  });

  return { projectId: input.projectId, sourceLocale, locales };
}

export interface SeedKeyInput {
  name: string;
  sourceText: string;
  /** Overrides on top of the state `createKeyState` produces. */
  translations?: Record<string, string>;
  status?: Record<string, TranslationStatus>;
  dirty?: boolean;
}

/**
 * Fixture writes in groups of this many.
 *
 * SMALLER THAN `MAX_BATCH_WRITES` ON PURPOSE, and not by accident of taste: the
 * chunk-boundary test seeds more than 500 keys, and the emulator would accept
 * them in one batch without a word (measured, `DEPLOY.md`) while production
 * refused. A harness that only works because the emulator is lenient is the
 * wrong instrument to prove chunking with. 400 leaves room for the project
 * document update that rides along with the last group.
 */
const SEED_BATCH_SIZE = 400;

/** Keys built through `@locapush/shared`'s own transitions, so the fixtures are legal states. */
export async function seedKeys(
  project: SeededProject,
  keys: readonly SeedKeyInput[],
): Promise<void> {
  const db = adminDb();
  const now = Timestamp.now();
  for (let start = 0; start < keys.length; start += SEED_BATCH_SIZE) {
    const batch = db.batch();
    for (const key of keys.slice(start, start + SEED_BATCH_SIZE)) {
      const state = createKeyState({
        sourceLocale: project.sourceLocale,
        locales: project.locales,
        sourceText: key.sourceText,
      });
      batch.set(db.doc(`projects/${project.projectId}/keys/${key.name}`), {
        name: key.name,
        namespace: namespaceOf(key.name),
        description: '',
        tags: [],
        type: 'text',
        placeholders: [],
        translations: { ...state.translations, ...key.translations },
        status: { ...state.status, ...key.status },
        sourceUpdatedAt: now,
        updatedAt: now,
        dirty: key.dirty ?? true,
        updatedBy: 'seed',
      });
    }
    await batch.commit();
  }
  await db.doc(`projects/${project.projectId}`).update({
    keyCount: keys.length,
    draftDirty: keys.some((key) => key.dirty ?? true),
  });
}

/**
 * The same chunking, for a test that has to CHANGE hundreds of seeded keys.
 *
 * `updates` is applied to every named key. Kept beside `seedKeys` so there is
 * one place in this harness that knows a batch has a limit.
 */
export async function updateKeys(
  projectId: string,
  names: readonly string[],
  updates: Record<string, unknown>,
): Promise<void> {
  const db = adminDb();
  for (let start = 0; start < names.length; start += SEED_BATCH_SIZE) {
    const batch = db.batch();
    for (const name of names.slice(start, start + SEED_BATCH_SIZE)) {
      batch.update(db.doc(`projects/${projectId}/keys/${name}`), updates);
    }
    await batch.commit();
  }
}

/** Every object under a prefix, by name, so "what is in this directory" is a measurement. */
export async function listObjects(prefix: string): Promise<string[]> {
  const [files] = await adminBucket().getFiles({ prefix });
  return files.map((file) => file.name).sort();
}

export async function readObject(path: string): Promise<string> {
  const [body] = await adminBucket().file(path).download();
  return body.toString('utf8');
}

export async function objectMetadata(path: string): Promise<{
  cacheControl: string | undefined;
  contentType: string | undefined;
}> {
  const [metadata] = await adminBucket().file(path).getMetadata();
  return { cacheControl: metadata.cacheControl, contentType: metadata.contentType };
}

/**
 * A bucket that performs every real write until the Nth `save`, then fails.
 *
 * WHAT THIS IS AND IS NOT. It is not a mock of the writer: every call is
 * delegated to the real emulator-backed bucket, every file written before the
 * fault genuinely lands, and every assertion the crash test makes afterwards is
 * read back out of the emulator rather than off a recorded call list. What is
 * synthesised is the FAILURE -- a connection dying mid-upload -- because the
 * Storage emulator cannot be made to produce one on demand (measured: it accepts
 * newlines, 1,300-character names and `../` in object names without complaint,
 * so there is no input that makes a real save fail at a chosen point).
 *
 * What it therefore cannot prove: behaviour under SIGKILL specifically. Nothing
 * in the publish path has a `finally`, a cleanup step or a rollback, so an
 * exception and a process death leave the same bytes behind -- but that is an
 * argument, and the test only measures the exception.
 */
/** A property of the real object, with `this` still pointing at the real object. */
function bound(target: object, property: string | symbol): unknown {
  const value: unknown = Reflect.get(target, property);
  if (typeof value !== 'function') return value;
  return (value as (...args: unknown[]) => unknown).bind(target);
}

export function bucketFailingAfter(saves: number): BundleBucket {
  const real = adminBucket();
  let performed = 0;

  const wrapFile = (file: ReturnType<BundleBucket['file']>): ReturnType<BundleBucket['file']> =>
    new Proxy(file, {
      get(target, property: string | symbol) {
        if (property === 'save') {
          return async (...args: unknown[]): Promise<void> => {
            if (performed >= saves) {
              throw new Error('ECONNRESET: the connection died mid-upload');
            }
            performed += 1;
            const save = target.save.bind(target) as (...rest: unknown[]) => Promise<void>;
            await save(...args);
          };
        }
        return bound(target, property);
      },
    });

  return new Proxy(real, {
    get(target, property: string | symbol) {
      if (property === 'file') {
        return (name: string) => wrapFile(target.file(name));
      }
      return bound(target, property);
    },
  });
}
