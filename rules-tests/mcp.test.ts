/**
 * The MCP connector's tools (`functions/src/mcp/tools.ts`, `docs/mcp-design.md` section 8) against
 * the real Firestore and Storage emulators, through the same publish and rollback the panel runs.
 *
 * The tools are called directly through a stand-in for `McpServer` that only records them: the
 * MCP wire protocol is the SDK's to test, the behaviour behind each tool is ours.
 */

import { randomUUID } from 'node:crypto';
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { Timestamp } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PERSON_LIMITS } from '../functions/src/mcp/config';
import { registerTools } from '../functions/src/mcp/tools';
import { ensureOwnSpace } from '../functions/src/mcp/space';
import {
  assertProjectCapability,
  assertWorkspaceCaller,
} from '../functions/src/workspaces/authorize';
import {
  adminBucket,
  adminDb,
  assertEmulated,
  seedKeys,
  seedProject,
  testProjectId,
} from './publish-harness';
import { createTestEnvironment, firestoreAs, MEMBER } from './test-env';

type ToolResult = { content: { text: string }[]; isError?: boolean };
type Handler = (input: Record<string, unknown>) => Promise<ToolResult>;

type Bucket = ReturnType<typeof adminBucket>;

function toolsFor(
  person: { uid: string; email: string },
  bucket: () => Bucket = adminBucket,
): Record<string, Handler> {
  const tools: Record<string, Handler> = {};
  const fake = {
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      tools[name] = handler;
    },
    registerPrompt: () => undefined,
  } as unknown as Parameters<typeof registerTools>[0];
  registerTools(
    fake,
    {
      db: adminDb(),
      publishDeps: () => ({ db: adminDb(), bucket: bucket(), now: () => new Date() }),
      bundleBaseUrl: () => 'https://storage.googleapis.com/test-bundles',
      now: () => new Date(),
    },
    person,
  );
  return tools;
}

async function call(tools: Record<string, Handler>, name: string, input: Record<string, unknown>) {
  const result = await tools[name]!(input);
  const text = result.content[0]!.text;
  return {
    isError: result.isError === true,
    text,
    body: result.isError ? undefined : (JSON.parse(text) as Record<string, unknown>),
  };
}

function newPerson(email = `dev-${randomUUID().slice(0, 6)}@gmail.com`) {
  return { uid: `mcp-test-${randomUUID().slice(0, 8)}`, email };
}

/** A person with an own space and one Flutter app (en, translated into `locales`). */
async function newApp(locales: string[] = ['tr']) {
  const person = newPerson();
  await ensureOwnSpace(adminDb(), person);
  const tools = toolsFor(person);
  const created = await call(tools, 'create_app', {
    name: 'App',
    platform: 'flutter',
    sourceLocale: 'en',
    locales,
  });
  return { person, tools, appId: created.body!.appId as string };
}

beforeAll(() => {
  assertEmulated();
});

describe('the connector flow in an own space', () => {
  it('creates, syncs, translates, publishes once and rolls back', async () => {
    const person = newPerson();
    await ensureOwnSpace(adminDb(), person);
    const tools = toolsFor(person);

    const created = await call(tools, 'create_app', {
      name: 'Habits',
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['tr'],
    });
    expect(created.isError).toBe(false);
    const appId = created.body!.appId as string;
    expect(created.body!.setup).toContain(appId);

    const synced = await call(tools, 'sync_strings', {
      appId,
      strings: {
        greeting: 'Hello {name}',
        items: '{count, plural, one {# item} other {# items}}',
        legacy_format: '%@ items',
        BadName: 'Nope',
      },
    });
    expect(synced.body).toMatchObject({ created: 2 });
    expect(synced.body!.skipped).toEqual(
      expect.arrayContaining([
        { key: 'legacy_format', reason: 'printf-placeholder' },
        { key: 'BadName', reason: 'invalid-key-name' },
      ]),
    );

    expect((await call(tools, 'add_languages', { appId, locales: ['ru'] })).body!.locales).toEqual([
      'tr',
      'ru',
    ]);

    const untranslated = await call(tools, 'get_untranslated', { appId, locale: 'tr' });
    expect((untranslated.body!.strings as { key: string }[]).map((s) => s.key)).toEqual([
      'greeting',
      'items',
    ]);

    const pushed = await call(tools, 'push_translations', {
      appId,
      translations: {
        tr: { greeting: 'Merhaba {name}', items: '{count, plural, one {# öğe} other {# öğe}}' },
        // Russian needs one, few, many, other: a plural with two forms would throw on a device.
        ru: { items: '{count, plural, one {# штука} other {# штук}}', greeting: 'Привет' },
      },
    });
    expect(pushed.body!.written).toBe(2);
    expect(pushed.body!.skipped).toEqual(
      expect.arrayContaining([
        { key: 'items', locale: 'ru', reason: 'plural_categories' },
        { key: 'greeting', locale: 'ru', reason: 'placeholders' },
      ]),
    );
    // Saving never publishes.
    expect((await adminDb().doc(`projects/${appId}`).get()).get('publishedVersion')).toBe(0);

    const first = await call(tools, 'publish_app', { appId });
    expect(first.body).toMatchObject({ published: true, version: 1, previousVersion: 0 });
    const again = await call(tools, 'publish_app', { appId });
    expect(again.body).toEqual({
      published: false,
      reason: 'nothing-to-publish',
      liveVersion: 1,
    });

    const key = await adminDb().doc(`projects/${appId}/keys/greeting`).get();
    expect(key.get('status.tr')).toBe('machine');
    const history = await key.ref.collection('history').where('kind', '==', 'machine').get();
    expect(history.docs[0]!.get('via')).toBe('mcp');

    await call(tools, 'sync_strings', { appId, strings: { greeting: 'Hi {name}' } });
    await call(tools, 'publish_app', { appId });
    const rolledBack = await call(tools, 'rollback_app', { appId, toVersion: 1 });
    expect(rolledBack.body).toMatchObject({ version: 3, rolledBackTo: 1, unpublishedStrings: 1 });
    const listed = await call(tools, 'list_releases', { appId });
    expect(listed.body!.releases).toMatchObject([
      { version: 3, rolledBackTo: 1 },
      { version: 2 },
      { version: 1 },
    ]);

    const apps = await call(tools, 'list_apps', {});
    expect((apps.body!.apps as { appId: string }[]).map((a) => a.appId)).toContain(appId);
  });

  it('never replaces a string a person reviewed', async () => {
    const person = newPerson();
    await ensureOwnSpace(adminDb(), person);
    const tools = toolsFor(person);
    const appId = (
      await call(tools, 'create_app', {
        name: 'A',
        platform: 'ios',
        sourceLocale: 'en',
        locales: ['tr'],
      })
    ).body!.appId as string;
    await call(tools, 'sync_strings', { appId, strings: { title: 'Home' } });
    await adminDb()
      .doc(`projects/${appId}/keys/title`)
      .update({ 'translations.tr': 'Ana sayfa', 'status.tr': 'reviewed' });
    const pushed = await call(tools, 'push_translations', {
      appId,
      translations: { tr: { title: 'Ev' } },
    });
    expect(pushed.body!.skipped).toEqual([{ key: 'title', locale: 'tr', reason: 'reviewed' }]);
    expect((await adminDb().doc(`projects/${appId}/keys/title`).get()).get('translations.tr')).toBe(
      'Ana sayfa',
    );
  });

  it('refuses a third app past the limit and another person entirely', async () => {
    const person = newPerson();
    await ensureOwnSpace(adminDb(), person);
    const tools = toolsFor(person);
    const ids: string[] = [];
    for (const name of ['A', 'B', 'C']) {
      ids.push(
        (
          await call(tools, 'create_app', {
            name,
            platform: 'flutter',
            sourceLocale: 'en',
            locales: [],
          })
        ).body!.appId as string,
      );
    }
    expect(
      (
        await call(tools, 'create_app', {
          name: 'D',
          platform: 'flutter',
          sourceLocale: 'en',
          locales: [],
        })
      ).text,
    ).toContain('limit');

    const stranger = newPerson();
    await ensureOwnSpace(adminDb(), stranger);
    for (const [name, input] of [
      ['publish_app', {}],
      ['list_releases', {}],
      ['rollback_app', { toVersion: 1 }],
      ['get_untranslated', { locale: 'tr' }],
    ] as const) {
      const refused = await call(toolsFor(stranger), name, { appId: ids[0], ...input });
      expect(refused.isError, name).toBe(true);
    }
  });

  it('reports busy while another publish holds the lease', async () => {
    const person = newPerson();
    await ensureOwnSpace(adminDb(), person);
    const tools = toolsFor(person);
    const appId = (
      await call(tools, 'create_app', {
        name: 'L',
        platform: 'flutter',
        sourceLocale: 'en',
        locales: ['tr'],
      })
    ).body!.appId as string;
    await call(tools, 'sync_strings', { appId, strings: { hi: 'Hi' } });
    await adminDb()
      .doc(`projects/${appId}`)
      .update({
        publishLease: {
          owner: 'someone-else',
          expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
        },
      });
    const result = await call(tools, 'publish_app', { appId });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('busy');
    expect((await call(tools, 'add_languages', { appId, locales: ['de'] })).text).toContain('busy');
  });
});

/** A bucket whose every use throws. */
const downBucket = new Proxy(
  {},
  {
    get: (_target, property) => {
      if (property === 'then') return undefined;
      throw new Error('storage is down');
    },
  },
) as Bucket;

describe('what the connector refuses or reports', () => {
  it('refuses a plural inside other text, which a Flutter app would show raw', async () => {
    const { tools, appId } = await newApp();
    const synced = await call(tools, 'sync_strings', {
      appId,
      strings: {
        inside: 'You have {count, plural, one {# item} other {# items}}',
        whole: '{count, plural, one {You have # item} other {You have # items}}',
      },
    });
    expect(synced.body).toMatchObject({ created: 1 });
    expect(synced.body!.skipped).toEqual([{ key: 'inside', reason: 'icu-inside-text' }]);
    const pushed = await call(tools, 'push_translations', {
      appId,
      translations: { tr: { whole: 'Sende {count, plural, one {# öğe} other {# öğe}} var' } },
    });
    expect(pushed.body!.skipped).toEqual([
      { key: 'whole', locale: 'tr', reason: 'icu-inside-text' },
    ]);
  });

  it('reports a translation whose key has no source string in the call', async () => {
    const { tools, appId } = await newApp();
    const synced = await call(tools, 'sync_strings', {
      appId,
      strings: { title: 'Home' },
      translations: { tr: { title: 'Ana sayfa', missing: 'Eksik' } },
    });
    expect(synced.body).toMatchObject({ created: 1, translationsWritten: 1 });
    expect(synced.body!.skipped).toEqual([
      { key: 'missing', locale: 'tr', reason: 'no-source-string' },
    ]);
  });

  it('refuses a language code the panel does not know', async () => {
    const person = newPerson();
    await ensureOwnSpace(adminDb(), person);
    const refused = await call(toolsFor(person), 'create_app', {
      name: 'J',
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['jp'],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('"jp"');
  });

  it('holds the app limit when create_app calls race', async () => {
    const person = newPerson();
    await ensureOwnSpace(adminDb(), person);
    const tools = toolsFor(person);
    const results = await Promise.all(
      ['A', 'B', 'C', 'D', 'E'].map((name) =>
        call(tools, 'create_app', { name, platform: 'flutter', sourceLocale: 'en', locales: [] }),
      ),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(3);
    const apps = await adminDb()
      .collection('projects')
      .where('workspaceId', '==', `mcp-${person.uid}`)
      .get();
    expect(apps.size).toBe(3);
  });

  it('removes no language when add_languages calls race', async () => {
    const { tools, appId } = await newApp();
    // Enough keys that one call is still writing them when the next one starts.
    await seedKeys(
      { projectId: appId, sourceLocale: 'en', locales: ['tr'] },
      Array.from({ length: 900 }, (_unused, i) => ({ name: `k${String(i)}`, sourceText: 'Hi' })),
    );
    const locales = ['de', 'fr', 'ja'];
    const results = await Promise.all(
      locales.map((locale) => call(tools, 'add_languages', { appId, locales: [locale] })),
    );
    // One call at a time: the others are told to try again.
    const added = locales.filter((_locale, i) => results[i]!.isError === false);
    expect(added.length).toBeGreaterThan(0);
    for (const refused of results.filter((r) => r.isError)) expect(refused.text).toContain('busy');

    const project = await adminDb().doc(`projects/${appId}`).get();
    expect([...(project.get('locales') as string[])].sort()).toEqual([...added, 'tr'].sort());
    const key = await adminDb().doc(`projects/${appId}/keys/k0`).get();
    for (const locale of [...added, 'tr']) expect(key.get(`status.${locale}`)).toBe('empty');
    // The turn is given back.
    expect((await call(tools, 'add_languages', { appId, locales })).body!.locales).toHaveLength(4);
  });

  it('caps releases per app per day, rollbacks included', async () => {
    const { tools, appId } = await newApp();
    await call(tools, 'sync_strings', { appId, strings: { hi: 'Hi' } });
    const batch = adminDb().batch();
    for (let version = 1; version <= 20; version += 1) {
      batch.set(adminDb().doc(`projects/${appId}/releases/${String(version).padStart(6, '0')}`), {
        version,
        publishedAt: Timestamp.now(),
        rolledBackTo: 1,
      });
    }
    await batch.commit();
    const rollback = await call(tools, 'rollback_app', { appId, toVersion: 1 });
    expect(rollback.isError).toBe(true);
    expect(rollback.text).toContain('limit');
    const publish = await call(tools, 'publish_app', { appId });
    expect(publish.isError).toBe(true);
    expect(publish.text).toContain('limit');
  });

  it('counts calls and strings per person per day, and refuses past the limit', async () => {
    const { person, tools, appId } = await newApp();
    const usage = adminDb().doc(`mcpUsage/${person.uid}`);
    const today = new Date().toISOString().slice(0, 10);
    // create_app was the first call.
    expect((await usage.get()).data()).toEqual({ day: today, calls: 1, strings: 0 });
    await call(tools, 'sync_strings', { appId, strings: { a: 'A', b: 'B' } });
    expect((await usage.get()).data()).toEqual({ day: today, calls: 2, strings: 2 });

    // One string short of the limit: a call with two is refused whole, a call with one passes.
    await usage.set({ day: today, calls: 2, strings: PERSON_LIMITS.stringsPerDay - 1 });
    const tooMany = await call(tools, 'push_translations', {
      appId,
      translations: { tr: { a: 'Ç', b: 'D' } },
    });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toContain('per person per day');
    const last = await call(tools, 'push_translations', {
      appId,
      translations: { tr: { a: 'Ç' } },
    });
    expect(last.body).toMatchObject({ written: 1 });

    // Reading counts as a call, and yesterday's count does not carry over.
    await usage.set({ day: today, calls: PERSON_LIMITS.callsPerDay, strings: 0 });
    expect((await call(tools, 'list_apps', {})).isError).toBe(true);
    await usage.set({ day: '2020-01-01', calls: PERSON_LIMITS.callsPerDay, strings: 0 });
    expect((await call(tools, 'list_apps', {})).isError).toBe(false);
    expect((await usage.get()).data()).toEqual({ day: today, calls: 1, strings: 0 });
  });

  it('counts every call of a batch that runs at once', async () => {
    const { person, tools } = await newApp();
    await Promise.all(Array.from({ length: 5 }, () => call(tools, 'list_apps', {})));
    expect((await adminDb().doc(`mcpUsage/${person.uid}`).get()).get('calls')).toBe(6);
  });

  it('refuses to publish an app too large for one release, and publishes nothing', async () => {
    const { tools, appId } = await newApp();
    const project = { projectId: appId, sourceLocale: 'en', locales: ['tr'] };
    // 21 keys of a million characters: past 20 million, and each under Firestore's 1 MiB a document.
    for (let i = 0; i < 21; i += 1) {
      await seedKeys(project, [
        { name: `big.k${String(i)}`, sourceText: 'x'.repeat(1_000_000), dirty: true },
      ]);
    }
    await adminDb().doc(`projects/${appId}`).update({ draftDirty: true });
    const refused = await call(tools, 'publish_app', { appId });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('more than one release can carry');
    expect((await adminDb().doc(`projects/${appId}`).get()).get('publishedVersion')).toBe(0);
    // The lease is given back: the refusal is about the app, not about a publish still running.
    expect((await call(tools, 'publish_app', { appId })).text).not.toContain('busy');
  });

  it('refuses an archived app', async () => {
    const { tools, appId } = await newApp();
    await adminDb().doc(`projects/${appId}`).update({ archived: true });
    const refused = await call(tools, 'publish_app', { appId });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('archived');
  });

  it('leaves nothing to publish after a description-only sync', async () => {
    const { tools, appId } = await newApp();
    await call(tools, 'sync_strings', { appId, strings: { title: 'Home' } });
    expect((await call(tools, 'publish_app', { appId })).body).toMatchObject({ published: true });
    const resynced = await call(tools, 'sync_strings', {
      appId,
      strings: { title: 'Home' },
      descriptions: { title: 'Tab bar label' },
    });
    expect(resynced.body).toMatchObject({ unchanged: 1 });
    const key = await adminDb().doc(`projects/${appId}/keys/title`).get();
    expect(key.get('description')).toBe('Tab bar label');
    expect(key.get('dirty')).toBe(false);
    expect((await adminDb().doc(`projects/${appId}`).get()).get('draftDirty')).toBe(false);
  });

  it('refuses a whole upload that would pass the key limit, writing nothing', async () => {
    const { tools, appId } = await newApp();
    await adminDb().doc(`projects/${appId}`).update({ keyCount: 4_900 });
    // 101 new keys are two transaction groups; the first alone would still fit under 5,000.
    const strings = Object.fromEntries(
      Array.from({ length: 101 }, (_, i) => [`k${String(i)}`, `Text ${String(i)}`]),
    );
    const refused = await call(tools, 'sync_strings', { appId, strings });
    expect(refused.isError).toBe(true);
    expect((await adminDb().collection(`projects/${appId}/keys`).get()).size).toBe(0);
  });

  it('takes over a lease whose holder died', async () => {
    const { tools, appId } = await newApp();
    await call(tools, 'sync_strings', { appId, strings: { hi: 'Hi' } });
    await adminDb()
      .doc(`projects/${appId}`)
      .update({
        publishLease: { owner: 'crashed', expiresAt: Timestamp.fromMillis(Date.now() - 1) },
      });
    const result = await call(tools, 'publish_app', { appId });
    expect(result.body).toMatchObject({ published: true });
    expect((await adminDb().doc(`projects/${appId}`).get()).get('publishLease')).toBeUndefined();
  });

  it('keeps saved strings waiting when publishing fails', async () => {
    const { person, tools, appId } = await newApp();
    await call(tools, 'sync_strings', { appId, strings: { hi: 'Hi' } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = await call(
      toolsFor(person, () => downBucket),
      'publish_app',
      { appId },
    );
    log.mockRestore();
    expect(failed.isError).toBe(true);
    expect((await call(tools, 'publish_app', { appId })).body).toMatchObject({ published: true });
  });

  it('logs an unexpected failure and keeps its details out of the reply', async () => {
    const { person, tools, appId } = await newApp();
    for (const hi of ['Hi', 'Hello']) {
      await call(tools, 'sync_strings', { appId, strings: { hi } });
      await call(tools, 'publish_app', { appId });
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await call(
      toolsFor(person, () => downBucket),
      'rollback_app',
      { appId, toVersion: 1 },
    );
    const logged = log.mock.calls.flat().map(String).join(' ');
    log.mockRestore();
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('storage is down');
    expect(logged).toContain('storage is down');
  });

  it('pages get_untranslated by size, leaving no key out', async () => {
    const { tools, appId } = await newApp();
    const names = Array.from({ length: 30 }, (_, i) => `k${String(i).padStart(2, '0')}`);
    await call(tools, 'sync_strings', {
      appId,
      strings: Object.fromEntries(names.map((name) => [name, 'x'.repeat(1_500)])),
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await call(tools, 'get_untranslated', {
        appId,
        locale: 'TR',
        ...(cursor === undefined ? {} : { cursor }),
      });
      expect(page.text.length).toBeLessThan(21_000);
      seen.push(...(page.body!.strings as { key: string }[]).map((row) => row.key));
      cursor = page.body!.nextCursor as string | undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 10);
    expect(seen).toEqual(names);
    expect(pages).toBe(3);
  });

  it('sends only what a translator needs, and refuses a cursor it did not make', async () => {
    const { tools, appId } = await newApp();
    await call(tools, 'sync_strings', {
      appId,
      strings: { bare: 'Home', full: 'Hi {name}' },
      descriptions: { full: 'Greeting' },
      translations: { tr: { full: 'Selam {name}' } },
    });
    await call(tools, 'sync_strings', { appId, strings: { full: 'Hello {name}' } });
    const page = await call(tools, 'get_untranslated', { appId, locale: 'tr' });
    expect(page.body!.strings).toEqual([
      { key: 'bare', source: 'Home' },
      {
        key: 'full',
        source: 'Hello {name}',
        current: 'Selam {name}',
        description: 'Greeting',
        placeholders: ['name'],
      },
    ]);
    for (const cursor of ['', 'a/b']) {
      const refused = await call(tools, 'get_untranslated', { appId, locale: 'tr', cursor });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('cursor');
    }
  });

  it('skips a string whose description is too long', async () => {
    const { tools, appId } = await newApp();
    const synced = await call(tools, 'sync_strings', {
      appId,
      strings: { title: 'Home', back: 'Back' },
      descriptions: { title: 'x'.repeat(2_001), back: 'x'.repeat(2_000) },
    });
    expect(synced.body).toMatchObject({
      created: 1,
      skipped: [{ key: 'title', reason: 'description-too-long' }],
    });
  });

  it('accepts a string key that is also a property of every object', async () => {
    const { tools, appId } = await newApp();
    const synced = await call(tools, 'sync_strings', {
      appId,
      strings: { constructor: 'Builder', title: 'Home' },
      descriptions: { title: 'Tab bar label' },
      translations: { tr: { title: 'Ana sayfa' } },
    });
    expect(synced.body).toMatchObject({ created: 2, translationsWritten: 1, skipped: [] });
  });
});

describe('an existing workspace keeps the panel domain rule', () => {
  it('admits a developer with an allowed address and refuses one outside it', async () => {
    const allowed = newPerson('dev@locapush.com');
    const outside = newPerson('dev@gmail.com');
    const project = await seedProject({
      projectId: testProjectId('mcp-ws'),
      memberUid: allowed.uid,
      memberEmail: allowed.email,
    });
    await seedKeys(project, [{ name: 'hello', sourceText: 'Hello' }]);
    const ws = `ws-${project.projectId}`;
    await adminDb()
      .doc(`workspaces/${ws}/members/${outside.uid}`)
      .set({ role: 'developer', locales: [], email: outside.email });

    const ok = await call(toolsFor(allowed), 'get_untranslated', {
      appId: project.projectId,
      locale: 'tr',
    });
    expect(ok.isError).toBe(false);
    const refused = await call(toolsFor(outside), 'get_untranslated', {
      appId: project.projectId,
      locale: 'tr',
    });
    expect(refused.isError).toBe(true);
  });
});

describe('connector collections are server-only', () => {
  let env: RulesTestEnvironment;
  beforeAll(async () => {
    env = await createTestEnvironment();
  });
  afterAll(async () => {
    await env.cleanup();
  });

  it('a connector space is read-only outside the connector, its owner included', async () => {
    // An address the panel admits: the domain is not what refuses the writes below.
    const person = newPerson(`owner-${randomUUID().slice(0, 6)}@locapush.com`);
    const space = await ensureOwnSpace(adminDb(), person);
    const tools = toolsFor(person);
    const created = await call(tools, 'create_app', {
      name: 'App',
      platform: 'ios',
      sourceLocale: 'en',
      locales: ['tr'],
    });
    const appId = created.body!.appId as string;
    await call(tools, 'sync_strings', { appId, strings: { hello: 'Hello' } });

    const db = firestoreAs(env, person);
    await assertSucceeds(db.doc(`projects/${appId}`).get());
    await assertSucceeds(db.doc(`projects/${appId}/keys/hello`).get());
    await assertFails(db.doc(`projects/${appId}`).update({ name: 'Renamed' }));
    await assertFails(db.doc(`projects/${appId}/keys/hello`).update({ description: 'x' }));
    await assertFails(db.doc(`projects/${appId}/keys/more`).set({ name: 'more' }));
    await assertFails(db.doc('projects/another').set({ name: 'Another', workspaceId: space }));
    await assertFails(db.doc(`workspaces/${space}`).update({ name: 'Renamed' }));

    // The callables decide the same way, so machine translation and publishing stay out of reach.
    const caller = { uid: person.uid, email: person.email, emailVerified: true };
    await assertProjectCapability(adminDb(), appId, caller, 'read');
    for (const capability of ['editKeys', 'publish', 'editSettings', 'manageEngineKeys'] as const) {
      await expect(
        assertProjectCapability(adminDb(), appId, caller, capability),
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }
    expect((await assertWorkspaceCaller(adminDb(), space, caller)).role).toBe('viewer');
  });

  for (const collection of ['mcpClients', 'mcpRequests', 'mcpGrants', 'mcpUsage']) {
    it(`a signed-in client can neither read nor write ${collection}`, async () => {
      const db = firestoreAs(env, MEMBER);
      await assertFails(db.collection(collection).doc('x').get());
      await assertFails(db.collection(collection).doc('x').set({ uid: MEMBER.uid }));
    });
  }
});
