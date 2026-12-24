/**
 * BYO key (option B), against a real Firestore emulator: the callables' cores and gate, the
 * envelope, and the engine chain using a project's own key — with the provider mocked at the HTTP
 * layer, so the REAL DeepL adapter, the real `providerWithProjectKeys` and the real `liveWorkerDeps`
 * run, and the only fake is the network.
 *
 * SECRECY. Every path below is driven with one SENTINEL key while every log line the code writes is
 * recorded (`firebase-functions`' logger is replaced by a recorder). The last describe asserts the
 * sentinel appears in no log line, no error, no response and no stored document.
 *
 * Own Firestore namespace (`demo-locapush-engine-keys`) and its own default app, so `liveWorkerDeps`
 * (which calls `getFirestore()`) reads this suite's data. NO SKIP PATH.
 */

import { randomBytes } from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyDoc, ProjectDoc } from '@locapush/shared';

const logLines: string[] = [];
vi.mock('firebase-functions', async (importOriginal) => {
  const original = await importOriginal<typeof import('firebase-functions')>();
  const record =
    (level: string) =>
    (...args: unknown[]): void => {
      logLines.push(`${level} ${JSON.stringify(args)}`);
    };
  return {
    ...original,
    logger: {
      ...original.logger,
      debug: record('debug'),
      log: record('log'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
      write: record('write'),
    },
  };
});

// Imported after the mock is declared (vi.mock is hoisted; these are the mocked graph).
const { isPublishError } = await import('../../src/publish/errors');
const { assertProjectCapability } = await import('../../src/workspaces/authorize');
const { parseKek, openEngineKey, EngineKeyCryptoError } =
  await import('../../src/engine-keys/crypto');
const {
  clearEngineKey,
  getEngineKeyStatus,
  isEngineKeyError,
  readProjectEngineKeys,
  requireEngineKey,
  setEngineKey,
} = await import('../../src/engine-keys/store');
const { toHttpsError } = await import('../../src/engine-keys/callables');
const { liveWorkerDeps } = await import('../../src/mt/worker');
const { runBulkTranslation } = await import('../../src/runs/runs');
const { isRunError } = await import('../../src/runs/errors');

type Kek = NonNullable<ReturnType<typeof parseKek>>;
type KeyCheck = 'verified' | 'rejected' | 'unverified';

const NAMESPACE = 'demo-locapush-engine-keys';
const WS = 'ws-byo';
const AT = new Date('2026-11-06T09:00:00.000Z');
/** The key every path is driven with. If this string shows up anywhere observable, the test fails. */
const SENTINEL = 'SENTINEL-byo-9f3c1e7a-not-a-real-key:fx';
const DEPLOYMENT_DEEPL = 'deployment-deepl-key-0000:fx';

let app: App;
let db: Firestore;
const kekB64 = randomBytes(32).toString('base64');
const kek = parseKek(kekB64) as Kek;
/** Everything that left the code: responses, errors, stored documents. Logs are in `logLines`. */
const observed: string[] = [];

const who = (uid: string, email: string) => ({ uid, email, emailVerified: true });
const OWNER = who('o', 'owner@locapush.com');
const ADMIN = who('a', 'admin@locapush.com');
const DEVELOPER = who('d', 'dev@locapush.com');
const TRANSLATOR = who('t', 'tr@locapush.com');
const VIEWER = who('v', 'viewer@locapush.com');
const STRANGER = who('s', 'stranger@locapush.com');
const ROLES: [ReturnType<typeof who>, string][] = [
  [OWNER, 'owner'],
  [ADMIN, 'admin'],
  [DEVELOPER, 'developer'],
  [TRANSLATOR, 'translator'],
  [VIEWER, 'viewer'],
];

function deps(options: { kek?: Kek | undefined; verdict?: KeyCheck } = {}) {
  const verifierCalls: string[] = [];
  return {
    verifierCalls,
    deps: {
      db,
      now: () => AT,
      kek: () => ('kek' in options ? options.kek : kek),
      verify: (engine: string, key: string) => {
        verifierCalls.push(`${engine}:${key === SENTINEL ? 'sentinel' : 'other'}`);
        return Promise.resolve(options.verdict ?? 'verified');
      },
    },
  };
}

/** The refusal an action raised, recorded for the secrecy check. */
async function refusal(action: () => unknown): Promise<{ code: string; reason?: string }> {
  try {
    observed.push(JSON.stringify(await Promise.resolve(action())));
  } catch (error) {
    const http = toHttpsError(error, 'fallback');
    observed.push(String(error), JSON.stringify(http.toJSON()), http.message);
    if (isEngineKeyError(error)) return { code: error.code, reason: error.reason };
    if (isPublishError(error)) return { code: error.code };
    if (isRunError(error)) return { code: error.code, reason: error.reason };
    if (error instanceof EngineKeyCryptoError) return { code: 'crypto' };
    throw error;
  }
  return { code: 'passed' };
}

async function stored(projectId: string, engine = 'deepl') {
  const data = (await db.doc(`projects/${projectId}/engineKeys/${engine}`).get()).data();
  observed.push(JSON.stringify(data ?? null));
  return data;
}

let counter = 0;
async function project(chain: ProjectDoc['mtProviderChain'] = ['deepl']): Promise<string> {
  counter += 1;
  const id = `byo-${String(counter)}`;
  await db.doc(`projects/${id}`).set({
    name: id,
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr'],
    rtlLocales: [],
    memberUids: [],
    workspaceId: WS,
    keyCount: 1,
    publishedVersion: 0,
    draftDirty: false,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    mtProviderChain: chain,
    createdAt: AT,
    updatedAt: AT,
  });
  const key: KeyDoc = {
    name: 'greet.hello',
    namespace: 'greet',
    description: '',
    tags: [],
    type: 'text',
    placeholders: [],
    translations: { en: 'Hello', tr: '' },
    status: { en: 'source', tr: 'empty' },
    sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
    updatedAt: { seconds: 0, nanoseconds: 0 },
    dirty: false,
    updatedBy: OWNER.uid,
  };
  await db.doc(`projects/${id}/keys/greet.hello`).set(key);
  return id;
}

/* -------------------------------------------------------------------------------------------- */
/* The network, mocked: a DeepL that records which key authenticated each call                   */
/* -------------------------------------------------------------------------------------------- */

const deeplAuth: string[] = [];
function stubDeepl(): void {
  vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    deeplAuth.push(headers.Authorization ?? '(none)');
    if (href.includes('/v3/languages')) {
      return new Response(
        JSON.stringify([
          { lang: 'en', usable_as_source: true, usable_as_target: true },
          { lang: 'tr', usable_as_source: true, usable_as_target: true },
        ]),
        { status: 200 },
      );
    }
    if (href.includes('/v2/translate')) {
      const body = JSON.parse(init?.body as string) as { text: string[] };
      return new Response(
        JSON.stringify({ translations: body.text.map((text) => ({ text: `TR ${text}` })) }),
        { status: 200 },
      );
    }
    return new Response('not mocked', { status: 599 });
  });
}

/* -------------------------------------------------------------------------------------------- */

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined) {
    throw new Error('FIRESTORE_EMULATOR_HOST is unset. Run through emulators:exec; never skip.');
  }
  // The DEFAULT app, so `liveWorkerDeps()`'s `getFirestore()` reads this namespace.
  app = initializeApp({ projectId: NAMESPACE });
  db = getFirestore(app);
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const cleared = await fetch(
    `http://${host}/emulator/v1/projects/${NAMESPACE}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  expect(cleared.ok).toBe(true);
  const control = db.doc('control/c');
  await control.set({ ok: true });
  expect((await control.get()).data()).toEqual({ ok: true });
  await db.doc(`workspaces/${WS}`).set({ name: 'BYO', memberUids: ROLES.map(([u]) => u.uid) });
  for (const [user, role] of ROLES) {
    await db
      .doc(`workspaces/${WS}/members/${user.uid}`)
      .set({ role, locales: [], email: user.email });
  }
});

afterAll(async () => {
  await deleteApp(app);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.BYO_KEY_ENCRYPTION_KEY;
  delete process.env.DEEPL_API_KEY;
});

/* -------------------------------------------------------------------------------------------- */

describe('who may manage keys', () => {
  it.each([
    [OWNER, 'passed'],
    [ADMIN, 'passed'],
    [DEVELOPER, 'permission-denied'],
    [TRANSLATOR, 'permission-denied'],
    [VIEWER, 'permission-denied'],
    [STRANGER, 'permission-denied'],
  ])('manageEngineKeys: %o → %s', async (caller, expected) => {
    const id = await project();
    expect(
      (await refusal(() => assertProjectCapability(db, id, caller, 'manageEngineKeys'))).code,
    ).toBe(expected);
  });

  it('every workspace role may read the status; a stranger may not', async () => {
    const id = await project();
    for (const [user] of ROLES) {
      expect((await refusal(() => assertProjectCapability(db, id, user, 'read'))).code).toBe(
        'passed',
      );
    }
    expect((await refusal(() => assertProjectCapability(db, id, STRANGER, 'read'))).code).toBe(
      'permission-denied',
    );
  });
});

describe('set, status, clear', () => {
  it('stores the key sealed, reports only the suffix, and opens back to the same key', async () => {
    const id = await project();
    const { deps: d, verifierCalls } = deps();
    const response = await setEngineKey(d, {
      projectId: id,
      engine: 'deepl',
      key: SENTINEL,
      uid: OWNER.uid,
    });
    observed.push(JSON.stringify(response));
    expect(response).toEqual({ engine: 'deepl', suffix: 'y:fx', verified: true });
    expect(verifierCalls).toEqual(['deepl:sentinel']);

    const doc = await stored(id);
    expect(doc).toMatchObject({ v: 1, kekId: kek.id, suffix: 'y:fx', setBy: OWNER.uid });
    expect((doc?.verifiedAt as { toDate(): Date }).toDate().toISOString()).toBe(AT.toISOString());
    expect(JSON.stringify(doc)).not.toContain('SENTINEL');

    // Round trip, through the worker's reader.
    expect(await readProjectEngineKeys(db, kek, id)).toEqual({ deepl: { key: SENTINEL } });

    const managerView = await getEngineKeyStatus(d, { projectId: id, canManage: true });
    const otherView = await getEngineKeyStatus(d, { projectId: id, canManage: false });
    observed.push(JSON.stringify(managerView), JSON.stringify(otherView));
    expect(managerView).toEqual({
      engines: {
        deepl: { set: true, suffix: 'y:fx', verifiedAt: AT.toISOString() },
        claude: { set: false, suffix: null, verifiedAt: null },
      },
      available: true,
      canManage: true,
    });
    expect(otherView.engines.deepl).toEqual({
      set: true,
      suffix: null,
      verifiedAt: AT.toISOString(),
    });

    await clearEngineKey(d, { projectId: id, engine: 'deepl' });
    expect(await stored(id)).toBeUndefined();
    expect(
      (await getEngineKeyStatus(d, { projectId: id, canManage: true })).engines.deepl.set,
    ).toBe(false);
  });

  it('refuses cleanly with no KEK, and never sends the key to the provider', async () => {
    const id = await project();
    const { deps: d, verifierCalls } = deps({ kek: undefined });
    const result = await refusal(() =>
      setEngineKey(d, { projectId: id, engine: 'deepl', key: SENTINEL, uid: OWNER.uid }),
    );
    expect(result).toEqual({ code: 'failed-precondition', reason: 'not-available' });
    expect(verifierCalls).toEqual([]);
    expect(await stored(id)).toBeUndefined();
    expect((await getEngineKeyStatus(d, { projectId: id, canManage: true })).available).toBe(false);
    // The human sentence, as the panel receives it.
    const http = toHttpsError(
      await setEngineKey(d, { projectId: id, engine: 'deepl', key: SENTINEL, uid: 'o' }).catch(
        (e: unknown) => e,
      ),
      'x',
    );
    expect(http.code).toBe('failed-precondition');
    expect(http.message).toMatch(/cannot be saved in this workspace yet/);
    expect(http.details).toEqual({ reason: 'not-available' });
  });

  it('a key the provider rejects is not stored', async () => {
    const id = await project();
    const { deps: d } = deps({ verdict: 'rejected' });
    expect(
      await refusal(() =>
        setEngineKey(d, { projectId: id, engine: 'deepl', key: SENTINEL, uid: 'o' }),
      ),
    ).toEqual({ code: 'invalid-argument', reason: 'rejected' });
    expect(await stored(id)).toBeUndefined();
  });

  it('a key that could not be checked is stored, marked not verified', async () => {
    const id = await project();
    const { deps: d } = deps({ verdict: 'unverified' });
    const response = await setEngineKey(d, {
      projectId: id,
      engine: 'claude',
      key: SENTINEL,
      uid: 'o',
    });
    observed.push(JSON.stringify(response));
    expect(response.verified).toBe(false);
    expect((await stored(id, 'claude'))?.verifiedAt).toBeNull();
  });

  it('refuses a malformed key before anything else', async () => {
    expect(await refusal(() => requireEngineKey({ key: 'short' }))).toEqual({
      code: 'invalid-argument',
      reason: 'malformed',
    });
    expect(await refusal(() => requireEngineKey({ key: `${SENTINEL} with space` }))).toEqual({
      code: 'invalid-argument',
      reason: 'malformed',
    });
    expect(requireEngineKey({ key: `  ${SENTINEL}\n` })).toBe(SENTINEL);
  });
});

describe('the envelope refuses tampering', () => {
  it('a flipped tag, a moved document and a different KEK all fail; the control opens', async () => {
    const id = await project();
    const other = await project();
    const { deps: d } = deps();
    await setEngineKey(d, { projectId: id, engine: 'deepl', key: SENTINEL, uid: 'o' });
    const sealed = (await stored(id)) as Record<string, string>;

    // Control: the untouched envelope opens.
    expect(openEngineKey(kek, id, 'deepl', sealed)).toBe(SENTINEL);

    const tag = Buffer.from(sealed.tag!, 'base64');
    tag[0] = tag[0]! ^ 0x01;
    const wrongTag = { ...sealed, tag: tag.toString('base64') };
    expect((await refusal(() => openEngineKey(kek, id, 'deepl', wrongTag))).code).toBe('crypto');
    // Associated data: the same bytes under another project, or another engine.
    expect((await refusal(() => openEngineKey(kek, other, 'deepl', sealed))).code).toBe('crypto');
    expect((await refusal(() => openEngineKey(kek, id, 'claude', sealed))).code).toBe('crypto');
    const otherKek = parseKek(randomBytes(32).toString('base64')) as Kek;
    expect((await refusal(() => openEngineKey(otherKek, id, 'deepl', sealed))).code).toBe('crypto');

    // Through the worker's reader: a tampered document is UNUSABLE, not a fallback.
    await db.doc(`projects/${id}/engineKeys/deepl`).set(wrongTag);
    const read = await readProjectEngineKeys(db, kek, id);
    observed.push(JSON.stringify(read));
    expect(JSON.stringify(read.deepl)).toContain('could not be decrypted');
  });

  it('a KEK that is not 32 bytes of base64 counts as absent', () => {
    expect(parseKek(undefined)).toBeUndefined();
    expect(parseKek(randomBytes(16).toString('base64'))).toBeUndefined();
    expect(parseKek('not base64 at all!')).toBeUndefined();
    expect(parseKek(kekB64)?.id).toBe(kek.id);
  });
});

describe('the engine chain uses the project key', () => {
  beforeEach(() => {
    deeplAuth.length = 0;
    stubDeepl();
  });

  it('a run authenticates with the project key, not the deployment key', async () => {
    const id = await project(['deepl']);
    await setEngineKey(deps().deps, { projectId: id, engine: 'deepl', key: SENTINEL, uid: 'o' });
    process.env.BYO_KEY_ENCRYPTION_KEY = kekB64;
    process.env.DEEPL_API_KEY = DEPLOYMENT_DEEPL;

    const result = await runBulkTranslation(
      liveWorkerDeps(),
      { projectId: id, locales: 'all', mode: 'missing', overwriteReviewed: false, uid: OWNER.uid },
      { deadline: new Date(Date.now() + 60_000), marginMs: 0 },
    );
    observed.push(JSON.stringify(result));
    expect(result).toMatchObject({ status: 'done', done: 1 });
    expect(deeplAuth.length).toBeGreaterThan(0);
    expect(new Set(deeplAuth)).toEqual(new Set([`DeepL-Auth-Key ${SENTINEL}`]));
    const key = (await db.doc(`projects/${id}/keys/greet.hello`).get()).data() as KeyDoc;
    expect(key.translations.tr).toBe('TR Hello');
  });

  it('control: with no project key the deployment key is used, as before BYO', async () => {
    const id = await project(['deepl']);
    process.env.BYO_KEY_ENCRYPTION_KEY = kekB64;
    process.env.DEEPL_API_KEY = DEPLOYMENT_DEEPL;
    const result = await runBulkTranslation(
      liveWorkerDeps(),
      { projectId: id, locales: 'all', mode: 'missing', overwriteReviewed: false, uid: OWNER.uid },
      { deadline: new Date(Date.now() + 60_000), marginMs: 0 },
    );
    expect(result).toMatchObject({ status: 'done', done: 1 });
    expect(new Set(deeplAuth)).toEqual(new Set([`DeepL-Auth-Key ${DEPLOYMENT_DEEPL}`]));
  });

  it('a stored key with no KEK is unusable: refused, never billed to the deployment key', async () => {
    const id = await project(['deepl']);
    await setEngineKey(deps().deps, { projectId: id, engine: 'deepl', key: SENTINEL, uid: 'o' });
    process.env.DEEPL_API_KEY = DEPLOYMENT_DEEPL; // and no BYO_KEY_ENCRYPTION_KEY
    const result = await refusal(() =>
      runBulkTranslation(
        liveWorkerDeps(),
        {
          projectId: id,
          locales: 'all',
          mode: 'missing',
          overwriteReviewed: false,
          uid: OWNER.uid,
        },
        { deadline: new Date(Date.now() + 60_000), marginMs: 0 },
      ),
    );
    expect(result.code).not.toBe('passed');
    expect(deeplAuth).toEqual([]);
  });
});

describe('the plaintext never leaves', () => {
  it('ran every path above with the sentinel, and the recorders can see (liveness controls)', () => {
    expect(observed.length).toBeGreaterThan(10);
    // The log recorder is live: an unexpected error is logged by the boundary...
    const before = logLines.length;
    const http = toHttpsError(
      new TypeError(`boom ${SENTINEL}`),
      'The key did not save. Try again.',
    );
    expect(logLines.length).toBe(before + 1);
    expect(logLines.at(-1)).toContain('TypeError');
    // ...by its NAME only: the message carrying the sentinel stays out of the log and the response.
    expect(logLines.at(-1)).not.toContain('SENTINEL');
    expect(JSON.stringify(http.toJSON())).not.toContain('SENTINEL');
    // And the `observed` filter can match: the sentinel is what the recorder would catch.
    expect([`x ${SENTINEL}`].filter((entry) => entry.includes('SENTINEL'))).toHaveLength(1);
  });

  it('appears in no log line', () => {
    expect(logLines.filter((line) => line.includes('SENTINEL'))).toEqual([]);
  });

  it('appears in no response, error or stored document', () => {
    expect(observed.filter((entry) => entry.includes('SENTINEL'))).toEqual([]);
  });
});
