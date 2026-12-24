/**
 * Does a read go to the project it names?
 *
 * WHY THIS FILE EXISTS, AND WHY IT IS NOT A UNIT TEST. Found by mutation on
 * 2026-09-10: pointing `commitImportPlan`'s pre-flight read at a different project id left
 * all 417 panel unit tests green, and failed only against emulators. The unit suite mocks
 * `firebase/firestore` and its `getDocs` returns a fixed snapshot without ever looking at
 * the path it was handed, so no assertion in that suite CAN see which project a read went
 * to. That is the mock's natural limit rather than a hole to force closed: a mock that
 * routed by path would be a partial reimplementation of Firestore, and the only thing it
 * could prove is the thing a real Firestore proves for free.
 *
 * So this file buys the coverage where it is cheap: two projects, owned by the same member,
 * each holding a key the other does not, and every read asserted against the project it
 * named. `projects.test.ts` already proves a NON-MEMBER cannot read a project; this proves
 * something different and untested — that a legitimate member's read, which the rules
 * happily allow against BOTH projects, still lands on the one the code asked for. No rule
 * can catch that mistake, which is exactly why it survived 417 green tests.
 *
 * THE SHARP INSTRUMENT IS THE SECOND TEST. `commitImportPlan` re-reads the key set
 * immediately before its first batch, and reconciles the plan against it: a key the plan
 * calls new but the read finds present becomes a `created_elsewhere` conflict, and a key
 * the plan calls existing but the read does not find becomes `deleted_elsewhere`. Both
 * arms are driven here, in one commit, by giving each project a key the other lacks. If
 * that read were scoped to the wrong project, BOTH conflicts would appear and nothing at
 * all would be written — which is precisely what the mutation did, and what this test now
 * catches.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { fetchKeys } from '@/lib/keys';
import { buildImportPlan } from '@/lib/import/diff';
import type { MappingEntry, ImportProject } from '@/lib/import/mapping';
import { commitImportPlan } from '@/lib/import/commit';
import {
  disposeExtraApps,
  emulatorGate,
  integrationProjectId,
  memberIdentity,
  primaryAuth,
  primaryDb,
  readDoc,
  seedKeys,
  seedProject,
  signIn,
  type SeededProject,
  type SignedIn,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

const SOURCE_LOCALE = 'en';
const TARGET_LOCALES = ['tr', 'de'];
const IMPORT_PROJECT: ImportProject = { sourceLocale: SOURCE_LOCALE, locales: TARGET_LOCALES };

/** `Key | Description | en | tr | de`, the same shape `import-commit.test.ts` maps. */
const MAPPING: MappingEntry[] = [
  { index: 0, header: 'Key', sampleValue: '', target: { kind: 'key' }, badge: 'auto' },
  {
    index: 1,
    header: 'Description',
    sampleValue: '',
    target: { kind: 'description' },
    badge: 'auto',
  },
  ...[SOURCE_LOCALE, ...TARGET_LOCALES].map((locale, offset) => ({
    index: 2 + offset,
    header: locale,
    sampleValue: '',
    target: { kind: 'locale' as const, locale },
    badge: 'mapped' as const,
  })),
];

const HEADER = ['Key', 'Description', SOURCE_LOCALE, ...TARGET_LOCALES];

/** Only ever seeded into project A. */
const ONLY_IN_A = 'scope.only_in_a';
/** Only ever seeded into project B. */
const ONLY_IN_B = 'scope.only_in_b';

/** `seedKeys` writes this as the source string; asserted to prove B was not overwritten. */
function seededSourceOf(keyName: string): string {
  return `Source of ${keyName}`;
}

/**
 * Two projects of this run's own, at ids that differ in their last character.
 *
 * The shared random base is not decoration. It is what let this test be FALSIFIED, and a
 * test whose failure mode has never been observed is a claim rather than a measurement.
 * With `…-a` and `…-b` derivable from one another, a mis-scope is a one-line edit —
 * `fetchKeys(db, projectId.replace(/-a$/, '-b'))` inside `commitImportPlan` — rather than
 * something that has to be plumbed in. RUN 2026-09-10, and the commit test below went red
 * with exactly the two conflicts it predicts:
 *
 *     [ { keyName: 'scope.only_in_a', reason: 'deleted_elsewhere' },
 *       { keyName: 'scope.only_in_b', reason: 'created_elsewhere' } ]
 *
 * Note what stays GREEN under that mutation: the `fetchKeys` test above, correctly, since
 * the mutation is inside `commitImportPlan` — and, measured the same day, all 427 panel
 * unit tests, with the pre-flight read pointed at a hard-coded project id that exists
 * nowhere. That is the finding this file was written for, reproduced against today's suite.
 */
async function twoProjects(
  member: SignedIn,
  slug: string,
): Promise<{ a: SeededProject; b: SeededProject }> {
  const options = { sourceLocale: SOURCE_LOCALE, locales: TARGET_LOCALES };
  const base = integrationProjectId(slug);
  const a = await seedProject(member, slug, { ...options, projectId: `${base}-a` });
  const b = await seedProject(member, slug, { ...options, projectId: `${base}-b` });
  // Liveness. Every claim below is "A is not B"; two ids that happened to be equal would
  // make all of them vacuous.
  expect(a.projectId).not.toBe(b.projectId);
  await seedKeys(member, a, [{ name: ONLY_IN_A }]);
  await seedKeys(member, b, [{ name: ONLY_IN_B }]);
  return { a, b };
}

describe('a read is scoped to the project it names', () => {
  it('fetchKeys returns one project keys and cannot see the other project keys', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('scope-fetch'));
    const { a, b } = await twoProjects(member, 'scope-fetch');

    const fromA = await fetchKeys(primaryDb, a.projectId);
    const fromB = await fetchKeys(primaryDb, b.projectId);

    // Asserted as the WHOLE list, not with `not.toContain`. "B's key is absent from A" is
    // trivially true of an empty read, and an empty read is what a mis-scoped or refused
    // query looks like — the false green this suite exists to remove. Equality makes the
    // presence of A's own key part of the same assertion.
    expect(fromA.map((key) => key.name)).toEqual([ONLY_IN_A]);
    expect(fromB.map((key) => key.name)).toEqual([ONLY_IN_B]);

    // And the same member is a genuine member of both (each project's workspace admits them, which
    // is why its legacy members are readable), so nothing above was decided by the rules refusing
    // one of the two reads.
    expect(
      await readDoc(primaryDb, ['projects', a.projectId, 'members', member.uid]),
    ).toBeDefined();
    expect(
      await readDoc(primaryDb, ['projects', b.projectId, 'members', member.uid]),
    ).toBeDefined();
  });

  it('commitImportPlan reconciles and writes against its own project, not another one', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('scope-commit'));
    const { a, b } = await twoProjects(member, 'scope-commit');

    // The plan the Import screen would build for project A: read A's stored keys, then
    // import a row that UPDATES A's own key and a row that CREATES a key whose name is
    // taken in B and free in A.
    const existingKeys = await fetchKeys(primaryDb, a.projectId);
    expect(existingKeys.map((key) => key.name)).toEqual([ONLY_IN_A]);

    const plan = buildImportPlan({
      rows: [
        HEADER,
        [ONLY_IN_A, '', 'Updated in A', 'A güncellendi', ''],
        [ONLY_IN_B, '', 'Created in A', '', ''],
      ],
      mapping: MAPPING,
      project: IMPORT_PROJECT,
      existingKeys,
      conflictRule: 'keep_reviewed',
      importedStatus: 'reviewed',
    });

    // Liveness control for the instrument itself. The assertions below are about what
    // happens to these two writes; a plan that had quietly become empty would make
    // `created: 0, updated: 0, conflicts: []` look like a pass.
    expect(plan.writes.map((write) => [write.keyName, write.isNew])).toEqual([
      [ONLY_IN_A, false],
      [ONLY_IN_B, true],
    ]);

    const result = await commitImportPlan(primaryDb, {
      projectId: a.projectId,
      plan,
      project: IMPORT_PROJECT,
      uid: member.uid,
      autoRetranslateOutdated: false,
    });

    // THE SCOPING CLAIM, both arms of it. If the pre-flight read had gone to B it would
    // have found `ONLY_IN_B` present (so the create becomes `created_elsewhere`) and
    // `ONLY_IN_A` absent (so the update becomes `deleted_elsewhere`), and this list would
    // hold two entries while `created` and `updated` were both zero.
    expect(result.conflicts).toEqual([]);
    expect(result.failure).toBeUndefined();
    expect(result).toMatchObject({ complete: true, created: 1, updated: 1 });

    // The writes landed in A...
    const updatedInA = await readDoc(primaryDb, ['projects', a.projectId, 'keys', ONLY_IN_A]);
    expect(updatedInA?.translations).toMatchObject({ en: 'Updated in A', tr: 'A güncellendi' });
    const createdInA = await readDoc(primaryDb, ['projects', a.projectId, 'keys', ONLY_IN_B]);
    expect(createdInA?.translations).toMatchObject({ en: 'Created in A' });

    // ...and B is untouched. The document ids are key names, so a mis-scoped WRITE would
    // have replaced B's key of the same name wholesale rather than creating anything.
    const inB = await readDoc(primaryDb, ['projects', b.projectId, 'keys', ONLY_IN_B]);
    expect(inB?.translations).toMatchObject({ en: seededSourceOf(ONLY_IN_B) });
    expect(await readDoc(primaryDb, ['projects', b.projectId, 'keys', ONLY_IN_A])).toBeUndefined();

    // The project counter moved on A only: `keyCount` rides in the same chunk as the keys.
    const projectA = await readDoc(primaryDb, ['projects', a.projectId]);
    const projectB = await readDoc(primaryDb, ['projects', b.projectId]);
    expect(projectA?.keyCount).toBe(2);
    expect(projectB?.keyCount).toBe(1);
  });
});
