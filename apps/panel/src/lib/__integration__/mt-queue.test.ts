/**
 * THE REGRESSION TEST. `projects/{projectId}/mtQueue/{queueId}` is server-only.
 *
 * This is the bug that produced this whole suite. A bulk machine-translate
 * action shipped writing `mtQueue` documents from the browser to bait the
 * Firestore trigger. Seventy-nine panel unit tests were green — they mock
 * `firebase/firestore`, so no rule was ever consulted — and `rules-tests/` was
 * green too, because it never runs the panel's code. Against the emulator the
 * member's write comes back `403 false for 'create'`. It was caught by hand.
 *
 * `lib/keys.ts` now stops at `planMachineTranslation`, which computes the
 * payload M3's callable Function will receive and writes NOTHING. This test
 * guards the rule that made that necessary: if anybody ever loosens the `mtQueue`
 * match, this goes red, and loosening it then has to be a decision somebody
 * makes on purpose rather than a side effect.
 */

import { collection, doc, getDoc, getDocs, setDoc, writeBatch } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MT_PROVIDER_CHAIN, mtQueueDocId } from '@locapush/shared';
import { fetchKeys, planMachineTranslation } from '@/lib/keys';
import {
  emulatorGate,
  expectPermissionDenied,
  expectRefused,
  memberIdentity,
  primaryAuth,
  primaryDb,
  seedKeys,
  seedProject,
  signIn,
} from './setup';

emulatorGate();

describe('mtQueue', () => {
  it('refuses a member’s create, refuses the read, and stays out of the panel’s reach', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('mt-queue'));
    const project = await seedProject(member, 'mt-queue', {
      sourceLocale: 'en',
      locales: ['tr', 'de'],
    });
    await seedKeys(member, project, [{ name: 'app.home.title' }]);

    const queueId = mtQueueDocId('app.home.title', 'tr');

    // A CONTROL FIRST. The same identity, the same project, one document over:
    // this write must succeed, or the refusals below would prove nothing —
    // a broken token or a missing membership would produce exactly the same
    // `permission-denied`.
    await setDoc(doc(primaryDb, 'projects', project.projectId, 'keys', 'app.control'), {
      name: 'app.control',
      namespace: 'app',
      translations: { en: 'Control' },
      status: { en: 'source' },
      dirty: true,
      updatedBy: member.uid,
    });
    expect(
      (await getDoc(doc(primaryDb, 'projects', project.projectId, 'keys', 'app.control'))).exists(),
    ).toBe(true);

    // (1) The write that shipped: a member creating a queue document.
    expectPermissionDenied(
      await expectRefused(() =>
        setDoc(doc(primaryDb, 'projects', project.projectId, 'mtQueue', queueId), {
          keyId: 'app.home.title',
          locale: 'tr',
          reason: 'empty',
          state: 'queued',
        }),
      ),
    );

    // (2) The same write inside a batch, which is how the bulk action did it —
    // a batch is refused as a whole, so the key writes beside it die too.
    expectPermissionDenied(
      await expectRefused(async () => {
        const batch = writeBatch(primaryDb);
        batch.set(doc(primaryDb, 'projects', project.projectId, 'mtQueue', queueId), {
          keyId: 'app.home.title',
          locale: 'tr',
        });
        batch.update(doc(primaryDb, 'projects', project.projectId, 'keys', 'app.home.title'), {
          dirty: true,
        });
        await batch.commit();
      }),
    );

    // (3) Reading it is denied as well: `allow read, write: if false`.
    expectPermissionDenied(
      await expectRefused(() =>
        getDoc(doc(primaryDb, 'projects', project.projectId, 'mtQueue', queueId)),
      ),
    );
    expectPermissionDenied(
      await expectRefused(() =>
        getDocs(collection(primaryDb, 'projects', project.projectId, 'mtQueue')),
      ),
    );

    // (4) And the panel's machine-translation path is pure: it plans the work
    // the callable will do and issues no write at all. If a future change makes
    // it write, assertions (1)-(3) are what will catch it.
    const keys = await fetchKeys(primaryDb, project.projectId);
    const plan = planMachineTranslation({
      projectId: project.projectId,
      keys,
      sourceLocale: project.sourceLocale,
      chain: DEFAULT_MT_PROVIDER_CHAIN,
    });
    expect(plan.cells).toBeGreaterThan(0);
    expect(plan.cellList.map((cell) => `${cell.keyId}:${cell.locale}`)).toContain(queueId);
  });
});
