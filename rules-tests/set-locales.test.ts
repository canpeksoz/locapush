/**
 * Changing a project's target locales after it HAS keys, end to end against real emulators.
 *
 * WHY THIS SUITE IS HERE AND NOT IN `functions/test`. The whole subject is the three-phase pass over
 * a `keys` collection — what every document looks like between the phases, what a half-finished run
 * leaves behind, and whether the project and its keys ever disagree in the direction that corrupts.
 * None of that is visible to a unit test with a fake database: the states worth asserting are states
 * of a real collection.
 *
 * THE INVARIANT UNDER TEST, stated once: **the project must never list a locale its keys do not
 * carry.** A key carrying an entry the project does not list is inert — coverage and the publisher
 * both iterate the project's list, and the enqueue callable skips a cell naming a locale the project
 * does not target. The reverse is the corruption the panel's editor refuses above `keyCount: 0` to
 * avoid: a locale that reports 100% coverage, is never machine-translated, and ships an empty file.
 */

import type { Firestore } from 'firebase-admin/firestore';
import { beforeAll, describe, expect, it } from 'vitest';
import { setProjectLocales } from '../functions/src/projects/set-locales';
import { isPublishError } from '../functions/src/publish/errors';
import {
  adminDb,
  assertEmulated,
  seedKeys,
  seedProject,
  testProjectId,
  type SeededProject,
} from './publish-harness';

const MEMBER = 'uid-locale-editor';

function deps() {
  return { db: adminDb() };
}

async function keyDoc(projectId: string, name: string) {
  const snapshot = await adminDb().doc(`projects/${projectId}/keys/${name}`).get();
  return snapshot.data() as
    | { translations: Record<string, string>; status: Record<string, string>; dirty?: boolean }
    | undefined;
}

async function projectDoc(projectId: string) {
  const snapshot = await adminDb().doc(`projects/${projectId}`).get();
  return snapshot.data() as
    { locales: string[]; rtlLocales: string[]; draftDirty: boolean } | undefined;
}

beforeAll(() => {
  // Refuses to run against anything but an emulator. A suite that wrote these documents into a real
  // project would be a very bad afternoon.
  assertEmulated();
});

async function projectWithKeys(slug: string, locales: string[]): Promise<SeededProject> {
  const project = await seedProject({
    projectId: testProjectId(slug),
    locales,
    memberUid: MEMBER,
  });
  /*
   * SEEDED CLEAN, and that is what makes the `dirty` assertions mean anything. `seedKeys` defaults
   * a new key to `dirty: true`, which is correct — a key that has never been published IS
   * unpublished — but it would make "this operation did not dirty anything" unfalsifiable. These
   * projects stand in for a published one, so the flags start where a publish leaves them.
   */
  await seedKeys(project, [
    { name: 'app.title', sourceText: 'Welcome', dirty: false },
    { name: 'app.cart', sourceText: 'Cart', dirty: false },
  ]);
  return project;
}

describe('adding a locale to a project that already has keys', () => {
  it('opens the hole on every key, so the locale is real rather than claimed', async () => {
    const project = await projectWithKeys('add', ['tr']);

    const result = await setProjectLocales(deps(), {
      projectId: project.projectId,
      locales: ['tr', 'es-MX', 'fr-CA'],
    });

    expect(result.added).toEqual(['es-MX', 'fr-CA']);
    expect(result.removed).toEqual([]);
    expect(result.keysTouched).toBe(2);

    // The PROJECT and the KEYS agree, which is the entire point.
    expect((await projectDoc(project.projectId))?.locales).toEqual(['tr', 'es-MX', 'fr-CA']);
    for (const name of ['app.title', 'app.cart']) {
      const key = await keyDoc(project.projectId, name);
      expect(Object.keys(key?.status ?? {}).sort()).toEqual(['en', 'es-MX', 'fr-CA', 'tr']);
      expect(key?.status['es-MX']).toBe('empty');
      expect(key?.translations['es-MX']).toBe('');
    }
  });

  it('does not dirty anything, because an empty cell ships nothing', async () => {
    const project = await projectWithKeys('add-clean', ['tr']);

    const result = await setProjectLocales(deps(), {
      projectId: project.projectId,
      locales: ['tr', 'pt-PT'],
    });

    expect(result.keysMarkedDirty).toBe(0);
    expect((await projectDoc(project.projectId))?.draftDirty).toBe(false);
    expect((await keyDoc(project.projectId, 'app.title'))?.dirty).toBe(false);
  });

  it('derives rtlLocales rather than being told them', async () => {
    const project = await projectWithKeys('add-rtl', ['tr']);
    await setProjectLocales(deps(), { projectId: project.projectId, locales: ['tr', 'ar', 'he'] });
    expect((await projectDoc(project.projectId))?.rtlLocales).toEqual(['ar', 'he']);
  });

  it('is idempotent: running it again writes nothing and reports nothing added', async () => {
    const project = await projectWithKeys('add-twice', ['tr']);
    await setProjectLocales(deps(), { projectId: project.projectId, locales: ['tr', 'de'] });

    const again = await setProjectLocales(deps(), {
      projectId: project.projectId,
      locales: ['tr', 'de'],
    });

    expect(again.added).toEqual([]);
    expect(again.removed).toEqual([]);
    // NOT "two keys, harmlessly rewritten": a pass over 5,000 documents that rewrites all of them
    // every time it is run is a different operation from one that converges.
    expect(again.keysTouched).toBe(0);
  });
});

describe('removing a locale', () => {
  it('drops it from every key, and dirties only the keys that were shipping it', async () => {
    const project = await projectWithKeys('remove', ['tr', 'de']);
    // `app.title` ships German; `app.cart` has the locale but nothing in it.
    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.title`)
      .update({ 'translations.de': 'Willkommen', 'status.de': 'reviewed' });

    const result = await setProjectLocales(deps(), {
      projectId: project.projectId,
      locales: ['tr'],
    });

    expect(result.removed).toEqual(['de']);
    expect(result.keysMarkedDirty).toBe(1);
    expect((await projectDoc(project.projectId))?.draftDirty).toBe(true);

    const title = await keyDoc(project.projectId, 'app.title');
    expect(title?.status.de).toBeUndefined();
    expect(title?.translations.de).toBeUndefined();
    expect(title?.dirty).toBe(true);

    // The one that shipped nothing loses the entry and stays clean: removing an empty cell changes
    // no published byte, and marking it would put a key in the unpublished count for no reason.
    const cart = await keyDoc(project.projectId, 'app.cart');
    expect(cart?.status.de).toBeUndefined();
    expect(cart?.dirty).toBe(false);
  });

  it('never removes the source locale, even when asked in the only way it can be', async () => {
    const project = await projectWithKeys('remove-source', ['tr']);
    // The source is not a target, so it cannot be in the list; the guard is that it survives a call
    // that drops everything else.
    await setProjectLocales(deps(), { projectId: project.projectId, locales: [] });
    const key = await keyDoc(project.projectId, 'app.title');
    expect(key?.status.en).toBe('source');
    expect(key?.translations.en).toBe('Welcome');
  });
});

describe('what it refuses', () => {
  it('refuses a project that does not exist rather than creating one', async () => {
    await expect(
      setProjectLocales(deps(), { projectId: 'no-such-project', locales: ['tr'] }),
    ).rejects.toSatisfy((error: unknown) => isPublishError(error) && error.code === 'not-found');
  });

  it('refuses a list containing the source locale', async () => {
    const project = await projectWithKeys('refuse-source', ['tr']);
    await expect(
      setProjectLocales(deps(), { projectId: project.projectId, locales: ['tr', 'en'] }),
    ).rejects.toSatisfy(
      (error: unknown) => isPublishError(error) && error.code === 'invalid-argument',
    );
    // AND NOTHING MOVED. A refusal that had already written half the pass would be worse than the
    // operation it refused.
    expect((await projectDoc(project.projectId))?.locales).toEqual(['tr']);
  });
});

/**
 * A Firestore whose batches stop committing after `after` of them.
 *
 * MODELLED ON `bucketFailingAfter` IN THE PUBLISH HARNESS, and for the identical reason: the
 * ordering below is only observable when a run DIES between phases, and the alternative way to
 * observe it would be a hook in `set-locales.ts` that exists for this test. This repo has a ruling
 * on that — "production code that exists for a test is code nobody dares touch later" — so the
 * failure is injected from outside, through the `db` the function already takes as an argument.
 *
 * A Proxy rather than a hand-written stub: the function uses `collection`, `doc`, `get` and `batch`,
 * and a stub would be a second implementation of Firestore that could pass while the real one fails.
 */
function dbFailingOnCommit(after: number): Firestore {
  const real = adminDb();
  let commits = 0;
  const bind = (target: object, prop: string | symbol): unknown => {
    const value = Reflect.get(target, prop) as unknown;
    return typeof value === 'function'
      ? (value as (...args: unknown[]) => unknown).bind(target)
      : value;
  };
  return new Proxy(real, {
    get(target, prop) {
      if (prop !== 'batch') return bind(target, prop);
      return () => {
        const batch = real.batch();
        return new Proxy(batch, {
          get(batchTarget, batchProp) {
            if (batchProp !== 'commit') return bind(batchTarget, batchProp);
            return async () => {
              if (commits >= after) {
                throw new Error('simulated crash: this batch did not commit');
              }
              commits += 1;
              return batchTarget.commit();
            };
          },
        });
      };
    },
  });
}

describe('the ordering that makes a half-finished run harmless', () => {
  it('never writes the project list before the keys carry the locale', async () => {
    /*
     * THE INVARIANT, PINNED BY KILLING THE RUN rather than by reading the code. The first batch
     * commit — the add phase — throws, so a correctly ordered pass has not touched the project
     * document yet and the project still lists what its keys carry.
     *
     * Move the project write above the add phase and this is the test that goes red: the project
     * would name `it` while every key lacks it, which is the state that reports 100% coverage, is
     * never machine-translated, and ships an empty file. Nothing else in this suite can tell the two
     * orders apart, because a run that completes converges either way.
     */
    const project = await projectWithKeys('order', ['tr']);

    await expect(
      setProjectLocales(
        { db: dbFailingOnCommit(0) },
        { projectId: project.projectId, locales: ['tr', 'it'] },
      ),
    ).rejects.toThrow(/simulated crash/);

    expect((await projectDoc(project.projectId))?.locales).toEqual(['tr']);
    expect((await keyDoc(project.projectId, 'app.title'))?.status.it).toBeUndefined();
  });

  it('leaves keys carrying the new locale even if the project write never happens', async () => {
    /*
     * THE CRASH THIS SUITE EXISTS FOR, simulated by doing phase 1 and stopping. The keys now carry
     * `it` and the project does not list it — the INERT direction. Coverage, the publisher and the
     * MT queue all iterate the project's list, so nothing sees `it` until the project write lands,
     * and the next run of this Function converges.
     *
     * The opposite state — the project listing a locale the keys lack — is the one that reports 100%
     * coverage and ships an empty file, and the phase order is what makes it unreachable.
     */
    const project = await projectWithKeys('crash', ['tr']);
    const db = adminDb();
    const batch = db.batch();
    for (const name of ['app.title', 'app.cart']) {
      batch.update(db.doc(`projects/${project.projectId}/keys/${name}`), {
        'translations.it': '',
        'status.it': 'empty',
      });
    }
    await batch.commit();

    expect((await projectDoc(project.projectId))?.locales).toEqual(['tr']);
    expect((await keyDoc(project.projectId, 'app.title'))?.status.it).toBe('empty');

    // Re-running converges: the project catches up, and the keys are not written a second time.
    const result = await setProjectLocales(deps(), {
      projectId: project.projectId,
      locales: ['tr', 'it'],
    });
    expect(result.added).toEqual(['it']);
    expect(result.keysTouched).toBe(0);
    expect((await projectDoc(project.projectId))?.locales).toEqual(['tr', 'it']);
  });
});
