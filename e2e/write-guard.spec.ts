/**
 * The write guard (`support/write-guard.ts`), tested where a write can be attempted for real: the
 * emulator suite, in `pnpm test:e2e` (project `write-guard`), so CI runs it.
 *
 * A guard is only worth its green if it has been seen to stop something. Each test below makes the
 * page attempt a write of one kind, then asserts two things: the guard named it, and the emulator
 * never received it (read back with the Admin SDK). Disable the guard (make `decide` allow
 * everything) and the first assertion of every test goes red; that mutation control is recorded in
 * docs/DECISIONS.md, "Prod read-only e2e".
 *
 * The first test needs no browser: it pins the policy table itself, request by request.
 */
import { expect, test, type BrowserContext, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import { adminDb, PROJECT } from './support/emulator';
import { onlyAuth } from './support/prod-target';
import { signIn } from './support/sign-in';
import {
  decide,
  describeBlocked,
  newGuardedContext,
  type GuardOptions,
  type WriteGuard,
} from './support/write-guard';

const FUNCTIONS = `http://127.0.0.1:${process.env.TMS_E2E_FUNCTIONS_PORT ?? ''}`;
const FIRESTORE = `http://${process.env.FIRESTORE_EMULATOR_HOST ?? ''}`;
const STORAGE = `http://${process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? ''}`;
const KEY = 'test.guard.blocked';

/** A WebChannel POST body, as the Firestore SDK encodes one. */
function channelBody(...messages: unknown[]): string {
  const params = new URLSearchParams({ count: String(messages.length), ofs: '0' });
  messages.forEach((message, i) => {
    params.set(`req${String(i)}___data__`, JSON.stringify(message));
  });
  return params.toString();
}

const DOC = 'projects/__FIREBASE_PROJECT_ID__/databases/(default)/documents';
const WRITE_CHANNEL =
  'https://firestore.googleapis.com/google.firestore.v1.Firestore/Write/channel?VER=8';

test.describe('the policy, request by request', () => {
  const cases: { what: string; method: string; url: string; body?: string; verdict: string }[] = [
    {
      what: 'a page load',
      method: 'GET',
      url: 'https://__FIREBASE_PROJECT_ID__.web.app/',
      verdict: 'allow',
    },
    {
      what: 'the bundle',
      method: 'GET',
      url: 'https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles/bundles/p/manifest.json',
      verdict: 'allow',
    },
    {
      what: 'a Firestore listen',
      method: 'POST',
      url: 'https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/channel?VER=8',
      body: channelBody({ addTarget: { query: {} } }),
      verdict: 'allow',
    },
    {
      what: 'the write-stream handshake',
      method: 'POST',
      url: WRITE_CHANNEL,
      body: channelBody({ database: 'projects/__FIREBASE_PROJECT_ID__/databases/(default)' }),
      verdict: 'allow',
    },
    {
      what: 'a key update on the write stream',
      method: 'POST',
      url: WRITE_CHANNEL,
      body: channelBody({
        streamToken: 'x',
        writes: [{ update: { name: `${DOC}/projects/p/keys/k`, fields: {} } }],
      }),
      verdict: 'block',
    },
    {
      what: 'an unparseable write-stream body',
      method: 'POST',
      url: WRITE_CHANNEL,
      body: 'count=1&ofs=0&req0___data__=%7Bnot-json',
      verdict: 'block',
    },
    {
      what: 'a REST query',
      method: 'POST',
      url: `https://firestore.googleapis.com/v1/${DOC}:runQuery`,
      body: '{}',
      verdict: 'allow',
    },
    {
      what: 'a REST commit',
      method: 'POST',
      url: `https://firestore.googleapis.com/v1/${DOC}:commit`,
      body: '{"writes":[]}',
      verdict: 'block',
    },
    {
      what: 'a REST document PATCH',
      method: 'PATCH',
      url: `https://firestore.googleapis.com/v1/${DOC}/projects/p`,
      verdict: 'block',
    },
    {
      what: 'checkServing',
      method: 'POST',
      url: 'https://europe-west1-__FIREBASE_PROJECT_ID__.cloudfunctions.net/checkServing',
      verdict: 'allow',
    },
    {
      what: 'publishRelease',
      method: 'POST',
      url: 'https://europe-west1-__FIREBASE_PROJECT_ID__.cloudfunctions.net/publishRelease',
      verdict: 'block',
    },
    {
      what: 'a Cloud Run URL (never recognised, so never allowed)',
      method: 'POST',
      url: 'https://checkserving-abc-ew.a.run.app/',
      verdict: 'block',
    },
    {
      what: 'a Storage upload',
      method: 'POST',
      url: 'https://firebasestorage.googleapis.com/v0/b/__FIREBASE_PROJECT_ID__.firebasestorage.app/o?name=x',
      verdict: 'block',
    },
    {
      what: 'the token refresh',
      method: 'POST',
      url: 'https://securetoken.googleapis.com/v1/token?key=k',
      verdict: 'allow',
    },
    {
      what: 'an account update',
      method: 'POST',
      url: 'https://identitytoolkit.googleapis.com/v1/accounts:update?key=k',
      verdict: 'block',
    },
    {
      what: 'a POST anywhere else',
      method: 'POST',
      url: 'https://example.com/collect',
      verdict: 'block',
    },
  ];
  for (const c of cases) {
    test(`${c.verdict}: ${c.what}`, () => {
      expect(decide({ method: c.method, url: c.url, postData: c.body ?? null }).verdict).toBe(
        c.verdict,
      );
    });
  }

  test('login mode lets sign-in through and still blocks data writes', () => {
    const login: GuardOptions = { mode: 'login' };
    const signInWithIdp = {
      method: 'POST',
      url: 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=k',
      postData: '{}',
    };
    expect(decide(signInWithIdp, login).verdict).toBe('allow');
    expect(decide(signInWithIdp).verdict).toBe('block');
    expect(
      decide(
        {
          method: 'POST',
          url: 'https://europe-west1-__FIREBASE_PROJECT_ID__.cloudfunctions.net/publishRelease',
          postData: '{}',
        },
        login,
      ).verdict,
    ).toBe('block');
  });

  test('a background write mixed with a real one is not passive', () => {
    const presence = {
      update: { name: `${DOC}/workspaces/operator/members/u1`, fields: {} },
      updateMask: { fieldPaths: [] },
      updateTransforms: [{ fieldPath: 'lastActiveAt', setToServerValue: 'REQUEST_TIME' }],
    };
    const alone = decide({
      method: 'POST',
      url: WRITE_CHANNEL,
      postData: channelBody({ streamToken: 'x', writes: [presence] }),
    });
    expect([alone.verdict, alone.passive]).toEqual(['block', true]);
    const mixed = decide({
      method: 'POST',
      url: WRITE_CHANNEL,
      postData: channelBody({
        streamToken: 'x',
        writes: [presence, { update: { name: `${DOC}/projects/p`, fields: { name: {} } } }],
      }),
    });
    expect([mixed.verdict, mixed.passive]).toEqual(['block', false]);
    // A role change on the same member document is not presence.
    const role = decide({
      method: 'POST',
      url: WRITE_CHANNEL,
      postData: channelBody({
        streamToken: 'x',
        writes: [
          {
            update: { name: `${DOC}/workspaces/operator/members/u1`, fields: { role: {} } },
            updateMask: { fieldPaths: ['role'] },
          },
        ],
      }),
    });
    expect([role.verdict, role.passive]).toEqual(['block', false]);
  });
});

test.describe('the guard in a real page, against the emulator', () => {
  test.describe.configure({ mode: 'serial' });

  let context: BrowserContext;
  let page: Page;
  let guard: WriteGuard;

  test.beforeAll(async ({ browser }, testInfo) => {
    if (!PROJECT.startsWith('demo-')) throw new Error('The guard spec runs on the emulator only.');
    const baseURL = testInfo.project.use.baseURL ?? '';
    // Sign in unguarded (the Auth emulator's sign-in is a write by design), keep only Auth.
    const warm = await browser.newContext({ baseURL });
    const signInPage = await warm.newPage();
    await signIn(signInPage);
    const session = onlyAuth(await warm.storageState({ indexedDB: true }), new URL(baseURL).origin);
    await warm.close();
    ({ context, guard } = await newGuardedContext(
      browser,
      { baseURL, storageState: session, viewport: { width: 1440, height: 900 } },
      { functionsOrigins: [FUNCTIONS], websocketOrigins: [new URL(baseURL).origin] },
    ));
    page = await context.newPage();
    await page.goto(`/p/${COBALT_PROJECT_ID}/keys`);
    await expect(page.getByText(/keys match the current filters\./)).toBeVisible();
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('a key created through the panel is blocked, and Firestore never gets it', async () => {
    await page.getByRole('button', { name: /New key/ }).click();
    await page.getByRole('textbox', { name: 'Key name' }).fill(KEY);
    await page.getByRole('textbox', { name: /^Source text in / }).fill('Blocked {name}');
    await page.getByRole('button', { name: 'Create key', exact: true }).click();

    await expect
      .poll(() => guard.unexpected().flatMap((entry) => entry.documents ?? []), {
        message: describeBlocked(guard.blocked),
      })
      .toContainEqual(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`);
    // It never arrived, and keeps not arriving while the SDK retries.
    for (let i = 0; i < 3; i += 1) {
      expect((await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`).get()).exists).toBe(
        false,
      );
      await page.waitForTimeout(1000);
    }
  });

  test('a write callable is blocked, and no release is published', async () => {
    const before = (await adminDb().doc(`projects/${COBALT_PROJECT_ID}`).get()).get(
      'publishedVersion',
    ) as number;
    const sent = await page.evaluate(async (url) => {
      try {
        await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ data: { projectId: 'cobalt', note: 'guard' } }),
        });
        return 'reached';
      } catch {
        return 'blocked';
      }
    }, `${FUNCTIONS}/${PROJECT}/europe-west1/publishRelease`);
    expect(sent).toBe('blocked');
    expect(guard.unexpected().map((entry) => entry.kind)).toContain('callable');
    const after = (await adminDb().doc(`projects/${COBALT_PROJECT_ID}`).get()).get(
      'publishedVersion',
    ) as number;
    expect(after).toBe(before);
  });

  test('a Firestore REST commit and a Storage upload are blocked', async () => {
    const results = await page.evaluate(
      async ({ commit, upload }) => {
        const attempt = async (url: string, body: string) => {
          try {
            await fetch(url, { method: 'POST', body });
            return 'reached';
          } catch {
            return 'blocked';
          }
        };
        return [
          await attempt(
            commit,
            JSON.stringify({
              writes: [{ update: { name: 'x', fields: { a: { stringValue: 'b' } } } }],
            }),
          ),
          await attempt(upload, 'bytes'),
        ];
      },
      {
        commit: `${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents:commit`,
        upload: `${STORAGE}/v0/b/${PROJECT}.appspot.com/o?name=guard.txt`,
      },
    );
    expect(results).toEqual(['blocked', 'blocked']);
    const kinds = guard.unexpected().map((entry) => entry.kind);
    expect(kinds).toContain('firestore-write');
    expect(kinds).toContain('storage-write');
  });

  test('control: reads still go through (the guard is not a page that loads nothing)', async () => {
    await page.reload();
    await expect(page.getByText(/keys match the current filters\./)).toBeVisible();
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  });
});
