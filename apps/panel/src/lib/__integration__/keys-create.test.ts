/**
 * `writeCreateKey` against the real rules.
 *
 * Creating a key is three writes in one transaction across two collections and a
 * parent document — key, history entry, project counter — and the transaction
 * READS before it writes, so it needs the `get` on `keys/{keyId}` to be
 * permitted as well as the writes. A mocked Firestore cannot tell anyone whether
 * that combination is allowed; this can.
 */

import { doc, getDoc } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { createKeyState } from '@locapush/shared';
import { DuplicateKeyError, fetchKeys, writeCreateKey } from '@/lib/keys';
import {
  disposeExtraApps,
  emulatorGate,
  memberIdentity,
  primaryAuth,
  primaryDb,
  readCollection,
  readDoc,
  seedProject,
  signIn,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

const KEY_NAME = 'app.home.title';

describe('writeCreateKey', () => {
  it('writes the key at its own name, with createKeyState’s status map, and moves the project', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('create-key'));
    const project = await seedProject(member, 'create-key', {
      sourceLocale: 'en',
      locales: ['tr', 'de'],
    });

    await writeCreateKey(primaryDb, {
      projectId: project.projectId,
      name: KEY_NAME,
      description: 'The greeting on the home screen',
      tags: ['home', 'launch'],
      sourceText: 'Hello',
      sourceLocale: project.sourceLocale,
      locales: project.locales,
      uid: member.uid,
    });

    // (a) The document id IS the key name. Read at that exact path, and confirm
    // the collection holds nothing else — an auto-id would show up here.
    const keys = await fetchKeys(primaryDb, project.projectId);
    expect(keys.map((entry) => entry.id)).toEqual([KEY_NAME]);

    const key = keys[0];
    expect(key).toBeDefined();
    if (key === undefined) return;

    // (b) The status map is the shared module's, not one assembled here: an
    // explicit `empty` hole per target locale, `source` for the source.
    const expected = createKeyState({
      sourceLocale: project.sourceLocale,
      locales: project.locales,
      sourceText: 'Hello',
    });
    expect(key.status).toEqual(expected.status);
    expect(key.translations).toEqual(expected.translations);
    expect(key.status).toEqual({ en: 'source', tr: 'empty', de: 'empty' });

    // (c) `dirty` is true: the key changed since the last publish.
    expect(key.dirty).toBe(true);
    expect(key.name).toBe(KEY_NAME);
    expect(key.namespace).toBe('app');
    expect(key.description).toBe('The greeting on the home screen');
    // The create row may carry tags now, and they are stored as given: the
    // transaction `set`s a document it has just proved absent, so there is no
    // merge to get wrong.
    expect(key.tags).toEqual(['home', 'launch']);
    expect(key.updatedBy).toBe(member.uid);

    // (d) The project moved with it — the same transaction, so if the rules had
    // refused the parent update nothing above would exist either.
    const stored = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(stored?.keyCount).toBe(1);
    expect(stored?.draftDirty).toBe(true);

    // (e) One `created` history entry, belonging to no locale.
    const history = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      KEY_NAME,
      'history',
    ]);
    expect(history.length).toBe(1);
    const entry = history[0]?.data;
    expect(entry?.kind).toBe('created');
    expect(entry?.before).toBe('');
    expect(entry?.after).toBe('Hello');
    expect(entry?.status).toBe('source');
    expect(entry?.by).toBe(member.uid);
    expect(entry?.locale).toBeUndefined();
    expect(entry?.at).toBeDefined();
  });

  it('declares the placeholders its source interpolates, as the key drawer derives them', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('create-placeholders'));
    const project = await seedProject(member, 'create-placeholders', {
      sourceLocale: 'en',
      locales: ['tr'],
    });

    const create = (name: string, sourceText: string): Promise<void> =>
      writeCreateKey(primaryDb, {
        projectId: project.projectId,
        name,
        description: '',
        tags: [],
        sourceText,
        sourceLocale: project.sourceLocale,
        locales: project.locales,
        uid: member.uid,
      });

    await create('greeting.named', 'Hello {name}, you have {count} new {name}');
    await create('greeting.plain', 'Hello');

    const named = await readDoc(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'greeting.named',
    ]);
    // Each name once, in first-appearance order, typed `string` — the drawer's default for a name
    // the source interpolates and nobody has declared.
    expect(named?.placeholders).toEqual([
      { name: 'name', type: 'string' },
      { name: 'count', type: 'string' },
    ]);
    // Control: a source with no `{...}` still stores an empty list, so the assertion above is not
    // satisfied by a writer that declares something for every key.
    const plain = await readDoc(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'greeting.plain',
    ]);
    expect(plain?.placeholders).toEqual([]);
  });

  it('refuses a duplicate name without overwriting the key that is there', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('duplicate-key'));
    const project = await seedProject(member, 'duplicate-key', {
      sourceLocale: 'en',
      locales: ['tr'],
    });

    const create = (sourceText: string): Promise<void> =>
      writeCreateKey(primaryDb, {
        projectId: project.projectId,
        name: KEY_NAME,
        description: sourceText === 'Hello' ? 'first' : 'second',
        tags: [],
        sourceText,
        sourceLocale: project.sourceLocale,
        locales: project.locales,
        uid: member.uid,
      });

    await create('Hello');
    // The document id is the key name, so a plain `set` would silently replace
    // the first key and lose every translation on it. The transaction's read is
    // the only thing that prevents it — and that read has to be allowed by the
    // rules, which is why this test belongs here and not only in a unit test.
    await expect(create('Goodbye')).rejects.toBeInstanceOf(DuplicateKeyError);

    const key = await readDoc(primaryDb, ['projects', project.projectId, 'keys', KEY_NAME]);
    // Proved by reading it back: the stored text is still the first one.
    expect(key?.translations).toEqual({ en: 'Hello', tr: '' });
    expect(key?.description).toBe('first');

    // The refused attempt left no trace anywhere else either: the transaction
    // is atomic, so its history entry and its `keyCount` bump are gone too.
    const history = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      KEY_NAME,
      'history',
    ]);
    expect(history.length).toBe(1);
    const stored = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(stored?.keyCount).toBe(1);

    // And nothing was written under a second document id.
    const secondary = await getDoc(
      doc(primaryDb, 'projects', project.projectId, 'keys', 'Goodbye'),
    );
    expect(secondary.exists()).toBe(false);
  });
});
