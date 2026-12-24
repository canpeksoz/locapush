/**
 * `scripts/exportProjectReadOnly.ts` (Item 8): the read-only wrapper refuses every write path
 * before the SDK is reached, and the flags refuse every way of pointing it at production by
 * accident. No emulator and no network: a write is refused synchronously, so a Firestore handle
 * that never connects is enough. The same wrapper over real snapshots (`snapshot.ref.set`) is
 * exercised against the emulator in `__integration__/export-read-only.test.ts`.
 */
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chooseTarget,
  decodeValue,
  encodeValue,
  ExportRefused,
  parseArgs,
  PRODUCTION_PROJECT,
  Pseudonyms,
  readOnly,
  ReadOnlyViolation,
  scrub,
  SECRET_FIELD,
} from '../../scripts/exportProjectReadOnly.ts';

let app: App;
let raw: Firestore;
let db: Firestore;

beforeAll(() => {
  app = initializeApp({ projectId: 'demo-unit-export' }, 'export-read-only-unit');
  raw = getFirestore(app);
  db = readOnly(raw);
});

afterAll(async () => {
  await deleteApp(app);
});

describe('readOnly', () => {
  // Each entry reaches a write through a different route; every one must throw before any I/O.
  const writes: [string, () => unknown][] = [
    ['db.batch', () => db.batch()],
    ['db.bulkWriter', () => db.bulkWriter()],
    ['db.runTransaction', () => db.runTransaction(() => Promise.resolve())],
    ['db.recursiveDelete', () => db.recursiveDelete(db.doc('projects/p'))],
    ['doc.set', () => db.doc('projects/p').set({ a: 1 })],
    ['doc.create', () => db.doc('projects/p').create({ a: 1 })],
    ['doc.update', () => db.doc('projects/p').update({ a: 1 })],
    ['doc.delete', () => db.doc('projects/p').delete()],
    ['collection.add', () => db.collection('projects').add({ a: 1 })],
    ['collection.doc().set', () => db.collection('projects').doc().set({ a: 1 })],
    [
      'nested doc.set',
      () => db.collection('projects').doc('p').collection('keys').doc('k').set({}),
    ],
    ['doc.parent.add', () => db.doc('projects/p').parent.add({})],
    ['doc.firestore.batch', () => db.doc('projects/p').firestore.batch()],
    [
      'query.firestore.batch',
      () => db.collection('projects').where('name', '==', 'x').firestore.batch(),
    ],
    ['onSnapshot', () => db.doc('projects/p').onSnapshot(() => undefined)],
    [
      'settings',
      () => {
        db.settings({});
      },
    ],
    ['assignment', () => Object.assign(db, { batch: () => undefined })],
  ];

  it.each(writes)('%s throws ReadOnlyViolation', (_name, write) => {
    expect(write).toThrow(ReadOnlyViolation);
  });

  it('still allows reference arithmetic and query building', () => {
    expect(db.collection('projects').doc('p').collection('keys').doc('k').path).toBe(
      'projects/p/keys/k',
    );
    expect(db.doc('projects/p').parent.id).toBe('projects');
    const query = db.collection('projects').where('name', '==', 'Cobalt').limit(1).select('name');
    expect(() => query.firestore.batch()).toThrow(ReadOnlyViolation);
  });

  it('control: the unwrapped handle does have these write methods', () => {
    expect(typeof raw.batch).toBe('function');
    expect(typeof raw.doc('projects/p').set).toBe('function');
  });
});

describe('flags', () => {
  it('refuses to run without --project', () => {
    expect(() => parseArgs([])).toThrow(ExportRefused);
    expect(() => parseArgs(['--project'])).toThrow(ExportRefused);
  });

  it('reads production only with the explicit production id and no emulator', () => {
    const options = parseArgs(['--project', PRODUCTION_PROJECT]);
    expect(options.name).toBe('Cobalt');
    expect(chooseTarget(options, {})).toBe('production');
    expect(() => chooseTarget(options, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:1' })).toThrow(
      ExportRefused,
    );
  });

  it('allows a demo- project only on an emulator, and refuses every other id', () => {
    expect(
      chooseTarget(parseArgs(['--project', 'demo-x']), { FIRESTORE_EMULATOR_HOST: 'h:1' }),
    ).toBe('emulator');
    expect(() => chooseTarget(parseArgs(['--project', 'demo-x']), {})).toThrow(ExportRefused);
    expect(() =>
      chooseTarget(parseArgs(['--project', 'some-other-prod']), { FIRESTORE_EMULATOR_HOST: 'h:1' }),
    ).toThrow(ExportRefused);
  });
});

describe('scrub', () => {
  it('pseudonymises people, keeps translations and usage counters, drops credentials', () => {
    const names = new Pseudonyms();
    names.uid('real-uid-a');
    const stripped = new Set<string>();
    const out = scrub(
      {
        email: 'cem@locapush.com',
        memberUids: ['real-uid-a', 'real-uid-b'],
        updatedBy: 'real-uid-b',
        lastEditor: 'real-uid-a',
        translations: { en: 'Contact cem@locapush.com' },
        mtUsage: { '2026-09#claude#x': { inputTokens: 5, outputTokens: 7 } },
        apiKey: 'x',
        nested: { accessToken: 'y', note: 'kept' },
      },
      names,
      stripped,
    );
    expect(out).toEqual({
      email: 'member-001@example.invalid',
      memberUids: ['user-001', 'user-002'],
      updatedBy: 'user-002',
      lastEditor: 'user-001',
      translations: { en: 'Contact cem@locapush.com' },
      mtUsage: { '2026-09#claude#x': { inputTokens: 5, outputTokens: 7 } },
      nested: { note: 'kept' },
    });
    expect([...stripped].sort()).toEqual(['apiKey', 'nested.accessToken']);
  });

  it('keeps system actors as they are', () => {
    expect(scrub({ updatedBy: 'system:mt' }, new Pseudonyms(), new Set())).toEqual({
      updatedBy: 'system:mt',
    });
  });

  it('the credential pattern does not match the token counters', () => {
    for (const name of ['inputTokens', 'outputTokens', 'cacheReadInputTokens']) {
      expect(SECRET_FIELD.test(name)).toBe(false);
    }
    for (const name of ['apiKey', 'api_key', 'secret', 'accessToken', 'token', 'privateKey']) {
      expect(SECRET_FIELD.test(name)).toBe(true);
    }
  });
});

describe('encode/decode', () => {
  it('round-trips timestamps through JSON', () => {
    const value = { at: new Timestamp(1_700_000_000, 123), list: [new Timestamp(1, 2)], n: null };
    const json = JSON.parse(JSON.stringify(encodeValue(value, 'v'))) as unknown;
    expect(decodeValue(json)).toEqual(value);
  });

  it('refuses a type Locapush does not store instead of flattening it', () => {
    expect(() => encodeValue({ ref: raw.doc('a/b') }, 'v')).toThrow(/unsupported type/);
  });
});
