/**
 * A Translator cannot publish, from the UI or from the API (brief section 8, M7 gate, 2026-11-09).
 *
 * The rules suites already show a translator cannot write a release document
 * (`rules-tests/membership.test.ts`), and `functions/test/__integration__/workspaces.test.ts`
 * shows `assertProjectCapability(..., 'publish')` refuses one. Neither drives the panel or the
 * deployed callable over HTTP; this spec does both, against the emulator suite:
 *
 *   - UI: the seeded account is made a Translator (Turkish) in workspace `operator` with a pending
 *     change. The topbar's Publish is a disabled button, not the link an editor gets. The Releases
 *     page is reachable by URL; since 2026-11-11 its publish button is disabled with the reason
 *     and the rollback menu is not offered, and nothing moved: `publishedVersion`, the release
 *     documents, the live bundle.
 *   - API: `publishRelease` and `rollbackRelease`, called over HTTP the way the client SDK does
 *     (the seed's own method), answer PERMISSION_DENIED.
 *
 * PAIRED CONTROL. The callables authorize BEFORE they parse (`callables.ts`), so a malformed
 * request would ALSO come back permission-denied and the API half would be green for the wrong
 * reason. The last test gives the same account its Owner role back and sends the very same
 * request bytes: it publishes v4. The refusal above was the role, not the request.
 */
import { expect, test, type Page } from 'playwright/test';
import { FieldValue } from 'firebase-admin/firestore';
import { DEFAULT_WORKSPACE_ID } from '@locapush/shared';
import { COBALT_PROJECT_ID, COBALT_USER } from '../scripts/fixtures/cobalt.mjs';
import { adminDb, fetchLiveBundle } from './support/emulator';
import { resetCobalt } from './support/reset';
import { newV2Context, signInV2 } from './support/v2';

const BASE = `/w/${DEFAULT_WORKSPACE_ID}/p/${COBALT_PROJECT_ID}`;
const SEEDED_VERSION = 3;
const REGION = 'europe-west1';

test.describe.configure({ mode: 'serial' });

let page: Page;
let uid = '';

/** The seeded account, signed in through the Auth emulator's REST API (the seed's method). */
async function idToken(): Promise<string> {
  const claims = {
    sub: COBALT_USER.googleSub,
    email: COBALT_USER.email,
    email_verified: true,
    name: COBALT_USER.displayName,
  };
  const auth = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
  expect(auth).not.toBe('');
  const response = await fetch(
    `http://${auth}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestUri: 'http://localhost',
        postBody: `id_token=${encodeURIComponent(JSON.stringify(claims))}&providerId=google.com`,
        returnSecureToken: true,
      }),
    },
  );
  expect(response.ok).toBe(true);
  const body = (await response.json()) as { localId: string; idToken: string };
  expect(body.localId).toBe(uid);
  return body.idToken;
}

/** A callable over HTTP, as the Firebase client SDK sends it. */
async function call(
  name: string,
  token: string,
  data: unknown,
): Promise<{ status: number; error?: { status?: string }; result?: { version?: number } }> {
  const host = process.env.TMS_FUNCTIONS_EMULATOR_HOST ?? '';
  expect(host).not.toBe('');
  const response = await fetch(
    `http://${host}/${process.env.GCLOUD_PROJECT ?? 'demo-locapush'}/${REGION}/${name}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ data }),
    },
  );
  const body = (await response.json()) as {
    error?: { status?: string };
    result?: { version?: number };
  };
  return { status: response.status, ...body };
}

function member() {
  return adminDb().doc(`workspaces/${DEFAULT_WORKSPACE_ID}/members/${uid}`);
}

async function publishedState() {
  const project = await adminDb().doc(`projects/${COBALT_PROJECT_ID}`).get();
  const releases = await adminDb().collection(`projects/${COBALT_PROJECT_ID}/releases`).get();
  const { manifest } = await fetchLiveBundle(COBALT_PROJECT_ID);
  return {
    publishedVersion: project.get('publishedVersion') as number,
    releases: releases.size,
    liveBundle: manifest.version,
  };
}

test.beforeAll(async ({ browser }, testInfo) => {
  await resetCobalt();
  // The seed's bootstrap made the account the workspace's only member, as Owner.
  const members = await adminDb().collection(`workspaces/${DEFAULT_WORKSPACE_ID}/members`).get();
  expect(members.size).toBe(1);
  const owner = members.docs[0]!;
  expect(owner.get('role')).toBe('owner');
  uid = owner.id;
  await member().update({ role: 'translator', locales: ['tr'] });
  // One pending change, so publishing is not blocked by "No changes since v3".
  const keys = await adminDb().collection(`projects/${COBALT_PROJECT_ID}/keys`).limit(1).get();
  await keys.docs[0]!.ref.update({ dirty: true, updatedAt: FieldValue.serverTimestamp() });
  await adminDb().doc(`projects/${COBALT_PROJECT_ID}`).update({ draftDirty: true });

  const context = await newV2Context(browser, testInfo);
  page = await context.newPage();
  await signInV2(page);
});

test.afterAll(async () => {
  await page.context().close();
});

test('UI: the topbar offers no Publish link, only a disabled button', async () => {
  // Until the workspace role loads, the panel treats everyone as a viewer, whose Publish is
  // disabled too; asserting then would measure the loading state. Focus mode on Turkish offers
  // "Mark reviewed and next" only to a role that may write Turkish, so once it shows, the role in
  // force is the Translator's, not the loading default.
  await page.goto(`${BASE}/keys/focus?locale=tr`);
  await expect(page.getByRole('button', { name: 'Mark reviewed and next' })).toBeVisible();
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('button', { name: 'Publish' })).toBeDisabled();
  await expect(banner.getByRole('link', { name: 'Publish' })).toHaveCount(0);
});

test('UI: Releases offers a Translator neither publish nor rollback, and says why', async () => {
  const before = await publishedState();
  expect(before).toEqual({
    publishedVersion: SEEDED_VERSION,
    releases: SEEDED_VERSION,
    liveBundle: SEEDED_VERSION,
  });
  // Product ruling 2026-11-11. Before it, this page let a Translator open the sheet and press
  // Publish, and only the server refused. ⌘P took them here; it does nothing now.
  await page.goto(`${BASE}/keys/focus?locale=tr`);
  await expect(page.getByRole('button', { name: 'Mark reviewed and next' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+p');
  await page.goto(`${BASE}/releases?review=1`);
  const button = page.getByRole('button', { name: 'Review and publish' });
  await expect(button).toBeDisabled();
  await expect(page.getByText("Your role can't publish. Ask an admin or developer.")).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Review and publish' })).toHaveCount(0);
  // The history is theirs to read (the control: the page did load its releases), without the
  // rollback menu.
  await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();
  await expect(page.getByText(`v${String(SEEDED_VERSION - 1)}`).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^More actions for v/ })).toHaveCount(0);
  expect(await publishedState()).toEqual(before);
});

test('API: publishRelease and rollbackRelease answer PERMISSION_DENIED', async () => {
  const before = await publishedState();
  const token = await idToken();
  const publish = await call('publishRelease', token, {
    projectId: COBALT_PROJECT_ID,
    note: 'api',
  });
  expect(publish.error?.status).toBe('PERMISSION_DENIED');
  const rollback = await call('rollbackRelease', token, {
    projectId: COBALT_PROJECT_ID,
    toVersion: 1,
  });
  expect(rollback.error?.status).toBe('PERMISSION_DENIED');
  expect(await publishedState()).toEqual(before);
});

test('control: the same account as Owner, the same request, publishes', async () => {
  await member().update({ role: 'owner', locales: [] });
  const publish = await call('publishRelease', await idToken(), {
    projectId: COBALT_PROJECT_ID,
    note: 'api',
  });
  expect(publish.error).toBeUndefined();
  expect(publish.result?.version).toBe(SEEDED_VERSION + 1);
  expect((await publishedState()).publishedVersion).toBe(SEEDED_VERSION + 1);
});
