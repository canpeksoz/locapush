/**
 * The panel's sign-in allow-list against the REAL rules (DECISIONS "M7 fixes" #1).
 *
 * The unit suite (`src/test/auth-allow-list.test.tsx`) mocks `firebase/firestore`, so nothing
 * there can say whether the account the panel is deciding about may READ `config/auth` at all —
 * it is signed in to Firebase but not yet admitted by the panel, and possibly by nobody. This
 * file answers that with real emulator tokens, and then follows the admitted account one step
 * further, to the project document the rules let it reach, so the panel's decision and the rules'
 * decision are measured against each other:
 *
 *   - a configured-domain account reads the list, is admitted, and reads its workspace's project;
 *   - a verified account from an unlisted domain reads the same list, is refused, and the rules
 *     refuse it the same project (the paired control);
 *   - signed out, the read is refused and the list falls back to the hard lock alone;
 *   - with the document deleted, the configured-domain account is refused (the control that the
 *     admission came from `config/auth` and from nothing else).
 *
 * `config/auth` is one global document, so every domain here is this run's own and the document
 * is deleted afterwards.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp } from 'firebase/app';
import { doc, getDoc } from 'firebase/firestore';
import { ALLOWED_EMAIL_DOMAIN, AUTH_CONFIG_DOC_PATH } from '@locapush/shared';
import { fetchAllowedDomains, isAllowedAccountFor } from '@/auth/allow-list';
import { createEmulatorApp, FIRESTORE_EMULATOR } from './firebase-emulator';
import {
  addWorkspaceMember,
  adminPatch,
  disposeExtraApps,
  emulatorGate,
  PROJECT_ID,
  randomSuffix,
  seedProject,
  signInAsExtra,
  type SignedIn,
} from './setup';

emulatorGate();

const RUN = randomSuffix();
const CONFIGURED = `it-allow-${RUN}.example`;
const UNLISTED = `it-other-${RUN}.example`;

async function deleteAuthConfig(): Promise<void> {
  const base = `http://${FIRESTORE_EMULATOR.host}:${String(FIRESTORE_EMULATOR.port)}`;
  const response = await fetch(
    `${base}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${AUTH_CONFIG_DOC_PATH}`,
    { method: 'DELETE', headers: { Authorization: 'Bearer owner' } },
  );
  if (!response.ok) throw new Error(`delete ${AUTH_CONFIG_DOC_PATH}: ${String(response.status)}`);
}

function verified(signedIn: SignedIn) {
  return { email: signedIn.user.email, emailVerified: signedIn.user.emailVerified };
}

let external: SignedIn;
let stranger: SignedIn;
let projectId: string;
let workspaceId: string;

beforeAll(async () => {
  await adminPatch(AUTH_CONFIG_DOC_PATH, { allowedDomains: [CONFIGURED] });
  external = await signInAsExtra(
    { sub: `it-allow-${RUN}`, email: `member.${RUN}@${CONFIGURED}` },
    'allow-external',
  );
  stranger = await signInAsExtra(
    { sub: `it-other-${RUN}`, email: `member.${RUN}@${UNLISTED}` },
    'allow-stranger',
  );
  // The configured-domain account creates a project in its own workspace (as admin), through the
  // same rules every member's writes go through; the stranger is made a member of THE SAME
  // workspace, so the only difference between the two below is the domain.
  const seeded = await seedProject(external, 'allow-list');
  projectId = seeded.projectId;
  workspaceId = seeded.workspaceId;
  await addWorkspaceMember(workspaceId, stranger, 'viewer', [], [external.uid]);
});

afterAll(async () => {
  await deleteAuthConfig();
  await disposeExtraApps();
});

describe('config/auth as the panel reads it', () => {
  it('both tokens are verified Google sign-ins (control for everything below)', () => {
    expect(external.user.emailVerified).toBe(true);
    expect(stranger.user.emailVerified).toBe(true);
    expect(external.user.email).toBe(`member.${RUN}@${CONFIGURED}`);
  });

  it('a configured-domain account reads the list and is admitted', async () => {
    const domains = await fetchAllowedDomains(external.db);
    expect(domains).toEqual([ALLOWED_EMAIL_DOMAIN, CONFIGURED]);
    expect(isAllowedAccountFor(verified(external), domains)).toBe(true);
  });

  it('...and the rules let it read its workspace project', async () => {
    const snapshot = await getDoc(doc(external.db, 'projects', projectId));
    expect(snapshot.exists()).toBe(true);
    expect(snapshot.get('workspaceId')).toBe(workspaceId);
  });

  it('an unlisted-domain account may not read the list, and is refused', async () => {
    // The list names customers' domains, so the rules show it only to the accounts it admits.
    await expect(getDoc(doc(stranger.db, AUTH_CONFIG_DOC_PATH))).rejects.toMatchObject({
      code: 'permission-denied',
    });
    const domains = await fetchAllowedDomains(stranger.db);
    expect(domains).toEqual([ALLOWED_EMAIL_DOMAIN]);
    expect(isAllowedAccountFor(verified(stranger), domains)).toBe(false);
  });

  it('...and the rules refuse it the same project, although it holds a membership', async () => {
    await expect(getDoc(doc(stranger.db, 'projects', projectId))).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('signed out, the read is refused and the list is the hard lock alone', async () => {
    const anonymous = createEmulatorApp(`tms-integration-allow-anon-${RUN}`);
    await expect(getDoc(doc(anonymous.db, AUTH_CONFIG_DOC_PATH))).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(fetchAllowedDomains(anonymous.db)).resolves.toEqual([ALLOWED_EMAIL_DOMAIN]);
    await deleteApp(anonymous.app);
  });

  it('with config/auth deleted, the configured-domain account is refused', async () => {
    await deleteAuthConfig();
    const domains = await fetchAllowedDomains(external.db);
    expect(domains).toEqual([ALLOWED_EMAIL_DOMAIN]);
    expect(isAllowedAccountFor(verified(external), domains)).toBe(false);
    // Put it back for any later test in this file.
    await adminPatch(AUTH_CONFIG_DOC_PATH, { allowedDomains: [CONFIGURED] });
  });
});
