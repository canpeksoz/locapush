/**
 * Revoking a pending invite from the Team page (found in the production walk of 2026-11-10: the
 * invite stayed listed as pending after Revoke, and a second Revoke answered "That invite no
 * longer exists").
 *
 * The owner creates an invite through the real dialog and the real callable, sees it under
 * Pending invites (THE PAIRED CONTROL: the row the test later expects gone was there), revokes
 * it, and the row leaves the list without a reload; the invite document is gone too. A reload
 * must not bring the row back.
 */
import { expect, test } from 'playwright/test';
import { DEFAULT_WORKSPACE_ID } from '@locapush/shared';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';
import { newV2Context, signInV2 } from './support/v2';

const INVITEE = 'revoke-walk@locapush.com';

async function invitesTo(email: string): Promise<number> {
  const found = await adminDb()
    .collection(`workspaces/${DEFAULT_WORKSPACE_ID}/invites`)
    .where('email', '==', email)
    .get();
  return found.size;
}

test.beforeAll(async () => {
  await resetCobalt();
});

test('a revoked invite leaves Pending invites, and stays gone after a reload', async ({
  browser,
}, testInfo) => {
  const context = await newV2Context(browser, testInfo);
  const owner = await context.newPage();
  await signInV2(owner);

  await owner.goto('/w/operator/team');
  await owner.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = owner.getByRole('dialog', { name: 'Invite people' });
  await dialog.getByRole('button', { name: /^Role/ }).click();
  await owner.getByRole('option', { name: 'Viewer', exact: true }).click();
  await dialog.getByLabel('Emails').fill(INVITEE);
  await dialog.getByRole('button', { name: 'Create invite', exact: true }).click();
  const shared = owner.getByRole('dialog', { name: 'Share the invite links' });
  await shared.getByRole('button', { name: 'Done', exact: true }).click();

  // Control: the invite is listed, and it exists.
  const revoke = owner.getByRole('button', { name: `Revoke invite for ${INVITEE}` });
  await expect(revoke).toBeVisible();
  expect(await invitesTo(INVITEE)).toBe(1);

  await revoke.click();
  await expect(owner.getByText(`Invite for ${INVITEE} revoked`).first()).toBeVisible();
  expect(await invitesTo(INVITEE)).toBe(0);
  await expect(revoke).toHaveCount(0);

  await owner.reload();
  await expect(owner.getByRole('heading', { name: /Pending invites/ })).toBeVisible();
  await expect(owner.getByRole('button', { name: `Revoke invite for ${INVITEE}` })).toHaveCount(0);
  await context.close();
});

/**
 * Two tabs (the main finding of the 2026-11-10 production walk). With the Firestore cache shared
 * across tabs (`persistentMultipleTabManager`) one tab held the stream, and a SECOND tab kept
 * listing a revoked invite, across reloads, until the first tab was closed. Measured here before
 * the fix: this test was red with the first page frozen and red with it simply open; the delete
 * reached the server and never reached the second page's list. Each tab now owns its own cache
 * (`apps/panel/src/lib/firebase.ts`), and the second page must show what the server holds.
 */
test('with a second tab open, a revoked invite still leaves the list', async ({
  browser,
}, testInfo) => {
  const email = 'revoke-two-tabs@locapush.com';
  const context = await newV2Context(browser, testInfo);
  const first = await context.newPage();
  await signInV2(first);
  await first.goto('/w/operator/team');
  await expect(first.getByRole('heading', { name: /Pending invites/ })).toBeVisible();

  const front = await context.newPage();
  await front.goto('/w/operator/team');
  await expect(front.getByRole('heading', { name: /Pending invites/ })).toBeVisible();
  await front.bringToFront();

  await front.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = front.getByRole('dialog', { name: 'Invite people' });
  await dialog.getByRole('button', { name: /^Role/ }).click();
  await front.getByRole('option', { name: 'Viewer', exact: true }).click();
  await dialog.getByLabel('Emails').fill(email);
  await dialog.getByRole('button', { name: 'Create invite', exact: true }).click();
  await front
    .getByRole('dialog', { name: 'Share the invite links' })
    .getByRole('button', { name: 'Done', exact: true })
    .click();

  // Control: the new invite reached this tab's list at all.
  const revoke = front.getByRole('button', { name: `Revoke invite for ${email}` });
  await expect(revoke).toBeVisible();
  await revoke.click();
  await expect.poll(() => invitesTo(email)).toBe(0);
  await expect(revoke).toHaveCount(0);
  await context.close();
});
