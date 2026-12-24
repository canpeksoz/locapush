/**
 * Everything the panel reads or writes about projects themselves.
 *
 * Kept in one module so the two facts that are easy to get wrong live next to each other: the
 * workspace filter every list query must carry (Item 1), and the single batch a project has to be
 * created in.
 *
 * Like `lib/keys.ts`, every function here takes the database as its first argument rather than
 * closing over the singleton — see that module's header for why the alternatives keep the import,
 * and `vitest.integration.config.ts` for the alias this replaced.
 *
 * EVERY READ HERE IS ONE-SHOT, AND STAYS THAT WAY. `lib/keys.ts` made the keys query live with
 * `onSnapshot` (M3, C3); nothing in this module followed it, deliberately. The approved change was
 * the keys query and only the keys query. `unpublishedChangeCount` is a `count()` aggregate, which
 * has no listener form at all — a live version would mean watching every dirty key to count them,
 * which is the read the aggregate exists to avoid — and the projects list is a screen you leave,
 * not one you sit in front of. Making either live would add watch streams nobody measured, and the
 * header's count would then update from two directions at once.
 */

import {
  collection,
  deleteField,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { z } from 'zod';
import {
  addMemberWrites,
  DEFAULT_AUTO_RETRANSLATE_OUTDATED,
  DEFAULT_MT_MODEL,
  isMtProvider,
  isRtlLocale,
  NEVER_PUBLISHED_VERSION,
  releaseDocId,
  type MtProvider,
  type MtUsageByBucket,
  type ProjectDoc,
  type ProjectOnboarding,
  type ProjectPlatform,
} from '@locapush/shared';

/**
 * A Firestore timestamp as `@locapush/shared` declares it — the wire shape, not either SDK's class.
 *
 * `.catch()` on every field is not laziness: a project document written before a field existed
 * must still render. A list that throws on one stale document shows nothing at all, which is a
 * worse answer than a project card with a zero in it.
 */
const timestampSchema = z
  .object({ seconds: z.number(), nanoseconds: z.number() })
  .catch({ seconds: 0, nanoseconds: 0 });

const projectDocSchema = z.object({
  name: z.string().catch(''),
  platform: z.enum(['flutter', 'ios', 'android', 'react_native']).catch('flutter'),
  sourceLocale: z.string().catch('en'),
  locales: z.array(z.string()).catch([]),
  rtlLocales: z.array(z.string()).catch([]),
  memberUids: z.array(z.string()).catch([]),
  keyCount: z.number().catch(0),
  publishedVersion: z.number().catch(NEVER_PUBLISHED_VERSION),
  draftDirty: z.boolean().catch(false),
  autoRetranslateOutdated: z.boolean().catch(DEFAULT_AUTO_RETRANSLATE_OUTDATED),
  mtModel: z.enum(['claude-sonnet-5', 'claude-opus-5']).catch(DEFAULT_MT_MODEL),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  /*
   * The two OPTIONAL redesign fields (lane A). zod drops keys it does not name, so without these
   * the shell could never see a project's workspace or its onboarding progress. Absent stays
   * absent (see `parseProject`), never a default.
   */
  workspaceId: z.string().optional().catch(undefined),
  onboarding: z.object({ step: z.number(), done: z.boolean() }).optional().catch(undefined),
  /* Item 5b: the archive fields. Optional, absent stays absent; a wrong type reads as absent. */
  archived: z.boolean().optional().catch(undefined),
  archivedAt: z
    .object({ seconds: z.number(), nanoseconds: z.number() })
    .optional()
    .catch(undefined),
  archivedBy: z.string().optional().catch(undefined),
});

/** The return type is the contract: whatever the schema tolerates, it must produce a `ProjectDoc`. */
export function parseProject(data: unknown): ProjectDoc {
  const { workspaceId, onboarding, archived, archivedAt, archivedBy, ...required } =
    projectDocSchema.parse(data);
  // An optional field the document does not carry stays ABSENT, not present-and-undefined.
  const project: ProjectDoc = {
    ...required,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(onboarding === undefined ? {} : { onboarding }),
    ...(archived === undefined ? {} : { archived }),
    ...(archivedAt === undefined ? {} : { archivedAt }),
    ...(archivedBy === undefined ? {} : { archivedBy }),
  };
  /*
   * THE TWO MACHINE-TRANSLATION FIELDS, carried through (redesign lane C, 2026-11-05). The schema
   * above strips every key it does not name, so until this was added `mtProviderChain` and
   * `mtUsage` never reached a screen: Settings described the DEFAULT chain whatever the project
   * stored, and its usage card always said nothing had been translated. Both stay optional and
   * absent when the document does not carry them, so every existing reader sees what it saw
   * before for such a project. The chain is narrowed to names this build can construct — the same
   * sanitising `resolveMtProviderChain` does again downstream — and the usage map to plain objects.
   */
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  if (Array.isArray(raw.mtProviderChain)) {
    project.mtProviderChain = raw.mtProviderChain.filter((entry) => isMtProvider(entry));
  }
  if (typeof raw.mtUsage === 'object' && raw.mtUsage !== null && !Array.isArray(raw.mtUsage)) {
    project.mtUsage = raw.mtUsage as MtUsageByBucket;
  }
  return project;
}

/**
 * The project's engine order (redesign lane C, Settings > Auto translation). One field on the
 * project document, which an owner, admin or developer may update (`firestore.rules`); the worker reads
 * it through `resolveMtProviderChain`, which drops anything it cannot construct.
 */
export async function writeMtProviderChain(
  db: Firestore,
  input: { projectId: string; chain: readonly MtProvider[] },
): Promise<void> {
  await updateDoc(doc(db, 'projects', input.projectId), {
    mtProviderChain: [...input.chain],
    updatedAt: serverTimestamp(),
  });
}

/**
 * Archive or unarchive a project (item 5b). One `updateDoc` touching the three archive fields and
 * `updatedAt`, which is exactly what the archive branch of `firestore.rules` admits for a workspace
 * Owner or Admin: archiving stamps the server time and the caller, unarchiving removes both. The
 * editor branch refuses any write that moves an archive field, so a Developer is refused here.
 *
 * Nothing else changes: releases and the published bundle are untouched, so shipped apps keep
 * downloading the last release.
 */
export async function writeProjectArchived(
  db: Firestore,
  input: { projectId: string; archived: boolean; uid: string },
): Promise<void> {
  await updateDoc(
    doc(db, 'projects', input.projectId),
    input.archived
      ? {
          archived: true,
          archivedAt: serverTimestamp(),
          archivedBy: input.uid,
          updatedAt: serverTimestamp(),
        }
      : {
          archived: false,
          archivedAt: deleteField(),
          archivedBy: deleteField(),
          updatedAt: serverTimestamp(),
        },
  );
}

/** One row of the projects list: the document, plus the two numbers the card needs beside it. */
export interface ProjectListItem {
  id: string;
  project: ProjectDoc;
  /**
   * Keys touched since the last publish, from a `count()` aggregate over `dirty == true`
   * (conflict report A3). The unit is KEYS, so editing eight locales of one key still reads as one.
   */
  unpublishedCount: number;
  /** When the current `publishedVersion` shipped; `null` when it never did, or we cannot tell. */
  publishedAt: Date | null;
}

/**
 * The exact number of unpublished changes.
 *
 * An aggregate rather than a counter on the project document: a counter can drift, and this
 * number appears in the header of every in-project screen, so drift would be visible everywhere.
 * `ProjectDoc.draftDirty` stays the cheap boolean for "is there anything at all".
 */
export async function unpublishedChangeCount(db: Firestore, projectId: string): Promise<number> {
  const snapshot = await getCountFromServer(
    query(collection(db, 'projects', projectId, 'keys'), where('dirty', '==', true)),
  );
  return snapshot.data().count;
}

/**
 * How many of a project's keys are deprecated (item 3), from a `count()` aggregate.
 *
 * `keyCount` on the project document counts every key, deprecated ones included (they still ship).
 * The redesigned Home shows live keys, so it subtracts this. An aggregate for the reason
 * {@link unpublishedChangeCount} gives: a second counter could drift. A single-field equality, so
 * no composite index.
 */
export async function deprecatedKeyCount(db: Firestore, projectId: string): Promise<number> {
  const snapshot = await getCountFromServer(
    query(collection(db, 'projects', projectId, 'keys'), where('deprecated', '==', true)),
  );
  return snapshot.data().count;
}

const releaseDateSchema = z.object({ publishedAt: z.object({ seconds: z.number() }) });

/**
 * The date under the version on a project card.
 *
 * It has to come from the release document because nothing on the project document records when a
 * publish happened, and inventing a date from `updatedAt` would be a lie — `updatedAt` moves on
 * every draft edit. When the release document is missing or shaped unexpectedly the answer is
 * `null`, and the card says `published` with no date rather than guessing.
 */
export async function fetchPublishedAt(
  db: Firestore,
  projectId: string,
  publishedVersion: number,
): Promise<Date | null> {
  if (publishedVersion === NEVER_PUBLISHED_VERSION) return null;

  const snapshot = await getDoc(
    doc(db, 'projects', projectId, 'releases', releaseDocId(publishedVersion)),
  );
  if (!snapshot.exists()) return null;

  const parsed = releaseDateSchema.safeParse(snapshot.data());
  return parsed.success ? new Date(parsed.data.publishedAt.seconds * 1000) : null;
}

/**
 * Every project this user can reach, sorted by name: the projects of every workspace they belong to.
 *
 * ITEM 1 (2026-11-05): ACCESS IS THE WORKSPACE MEMBERSHIP, so the list is too. Two queries, each
 * the exact shape a rule admits:
 *
 *   1. `workspaces` where `memberUids` array-contains me — "my workspaces" (the workspace `list`
 *      rule admits only this filter);
 *   2. per workspace, `projects` where `workspaceId == ws` — the project `list` rule reads exactly
 *      that field, so the query must carry it.
 *
 * The old `where('memberUids', 'array-contains', uid)` over `projects` is REFUSED by the rules now:
 * `memberUids` on a project is the legacy index and grants nothing. A collection query's rule is
 * evaluated against the query's filters, not the stored documents, so a filter the rule does not
 * read cannot be admitted. Both UIs call this function, so both list through the workspace.
 *
 * The SORT happens here in memory rather than as `orderBy('name')` in the query: a `where` plus an
 * `orderBy` on another field needs a composite index, which is a deploy dependency the emulator
 * does not enforce. House rule for this shape: a fully loaded collection is queried with a SINGLE
 * `where`, and every further filter and sort is done in memory.
 */
export async function fetchProjects(db: Firestore, uid: string): Promise<ProjectListItem[]> {
  const workspaces = await getDocs(
    query(collection(db, 'workspaces'), where('memberUids', 'array-contains', uid)),
  );
  const perWorkspace = await Promise.all(
    workspaces.docs.map((workspace) =>
      getDocs(query(collection(db, 'projects'), where('workspaceId', '==', workspace.id))),
    ),
  );

  const projects = await Promise.all(
    perWorkspace
      .flatMap((snapshot) => snapshot.docs)
      .map(async (projectSnapshot) => {
        const project = parseProject(projectSnapshot.data());
        const [unpublishedCount, publishedAt] = await Promise.all([
          unpublishedChangeCount(db, projectSnapshot.id),
          fetchPublishedAt(db, projectSnapshot.id, project.publishedVersion),
        ]);
        return { id: projectSnapshot.id, project, unpublishedCount, publishedAt };
      }),
  );

  // Locale-aware, so a Turkish or Arabic project name sorts the way a reader expects.
  return projects.sort((a, b) => a.project.name.localeCompare(b.project.name));
}

/** Reading ONE project is a membership question a bound document can answer, so `get` suffices. */
/** `fetchProject` found no document. Named, so a page can tell it from a failed read. */
export class ProjectNotFoundError extends Error {
  constructor(projectId: string) {
    super(`Project ${projectId} does not exist, or you are not a member of it.`);
    this.name = 'ProjectNotFoundError';
  }
}

/**
 * Whether a failed project read means "there is no such project for you", as opposed to a read
 * that did not get through. The rules refuse a project that does not exist exactly as they refuse
 * one you are not a member of (`permission-denied`: there is no document to find a membership
 * on), so the two cannot be told apart and are worded as one. Read by `name` and `code`, never
 * `instanceof`, for the reason `lib/callables.ts` gives.
 */
export function isProjectMissing(error: unknown): boolean {
  const shaped = error as { name?: unknown; code?: unknown } | null;
  return (
    shaped?.name === 'ProjectNotFoundError' ||
    shaped?.code === 'permission-denied' ||
    shaped?.code === 'not-found'
  );
}

/**
 * The `retry` of every query that reads one project. A project that is missing is an ANSWER, not
 * a failure: retrying it only kept the "Project not found" page on its skeleton for the three
 * default attempts (about ten seconds in production, 2026-11-12). A read that did not get through
 * keeps the default three retries.
 */
export function retryProjectRead(failureCount: number, error: Error): boolean {
  return !isProjectMissing(error) && failureCount < 3;
}

export async function fetchProject(db: Firestore, projectId: string): Promise<ProjectDoc> {
  const snapshot = await getDoc(doc(db, 'projects', projectId));
  if (!snapshot.exists()) {
    throw new ProjectNotFoundError(projectId);
  }
  return parseProject(snapshot.data());
}

export interface CreateProjectInput {
  name: string;
  platform: ProjectPlatform;
  sourceLocale: string;
  /** Target locales, never containing the source locale. */
  locales: string[];
  creatorUid: string;
  creatorEmail: string;
  /**
   * The workspace to file the project under. REQUIRED since Item 1: the only `create` rule left is
   * the workspace one, which admits an owner, admin or developer of this workspace and nobody else,
   * and a project without a `workspaceId` would be unreachable by everyone, its creator included.
   */
  workspaceId: string;
}

/** A project id is a Firestore auto-id, allocated client-side so the batch can reference it. */
function newProjectId(db: Firestore): string {
  return doc(collection(db, 'projects')).id;
}

/**
 * Create a project and its creator's membership in ONE batch.
 *
 * Since Item 1 ACCESS comes from the workspace: `firestore.rules` allows `create` only for an
 * owner, admin or developer of `input.workspaceId`, and the creator reaches the project through
 * that membership. The legacy membership pair below is still written (the bootstrap and the old
 * bookkeeping read it), and the rules accept its `members/{uid}` half only from a workspace editor
 * creating their OWN document, reading the project as this batch leaves it (`getAfter`). It grants
 * nothing.
 *
 * `members/{uid}` and `memberUids` are the same fact stored twice, and rules CANNOT enforce that
 * they move together: a rule sees only the write it is evaluating, never a sibling write in the
 * same batch. `addMemberWrites` is therefore the only guard, and it only guards anything if the
 * caller applies both of the writes it returns, together.
 *
 * The one adjustment made here is that the project half arrives from `addMemberWrites` as an
 * `update`, and the document does not exist yet — an `update` on a missing document fails the
 * whole batch. So its data is folded into the project's `set` instead. The array is still the one
 * the shared module computed; it is never hand-written at this call site.
 */
export async function createProject(db: Firestore, input: CreateProjectInput): Promise<string> {
  const projectId = newProjectId(db);

  const writes = addMemberWrites({
    projectId,
    uid: input.creatorUid,
    email: input.creatorEmail,
    role: 'admin',
    currentMemberUids: [],
  });
  const memberWrite = writes.find(
    (write) => write.path === `projects/${projectId}/members/${input.creatorUid}`,
  );
  const membershipOnProject = writes.find((write) => write.path === `projects/${projectId}`);
  if (memberWrite?.data === undefined || membershipOnProject?.data === undefined) {
    throw new Error('addMemberWrites did not return both halves of the membership pair.');
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'projects', projectId), {
    name: input.name,
    platform: input.platform,
    sourceLocale: input.sourceLocale,
    locales: input.locales,
    // Derived, not asked for: direction follows the language, so a picker checkbox could only
    // ever disagree with `isRtlLocale`.
    rtlLocales: input.locales.filter((locale) => isRtlLocale(locale)),
    keyCount: 0,
    publishedVersion: NEVER_PUBLISHED_VERSION,
    draftDirty: false,
    autoRetranslateOutdated: DEFAULT_AUTO_RETRANSLATE_OUTDATED,
    mtModel: DEFAULT_MT_MODEL,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    workspaceId: input.workspaceId,
    // The legacy `memberUids` index, still written so the two legacy halves stay in sync; since
    // Item 1 it grants nothing.
    ...membershipOnProject.data,
  });
  batch.set(doc(db, 'projects', projectId, 'members', input.creatorUid), memberWrite.data);
  await batch.commit();

  return projectId;
}

/**
 * ONE project as a list row: the document plus the card's two numbers, the same enrichment
 * {@link fetchProjects} does per document. For a project the caller reaches through its WORKSPACE
 * membership only (the workspace list itself is `lib/team.ts` `fetchWorkspaceProjectUsage`), where
 * the legacy `memberUids` list query cannot see it. A `get`, which the workspace rule admits.
 */
export async function fetchProjectListItem(
  db: Firestore,
  projectId: string,
): Promise<ProjectListItem> {
  const project = await fetchProject(db, projectId);
  const [unpublishedCount, publishedAt] = await Promise.all([
    unpublishedChangeCount(db, projectId),
    fetchPublishedAt(db, projectId, project.publishedVersion),
  ]);
  return { id: projectId, project, unpublishedCount, publishedAt };
}

/**
 * Record the onboarding wizard's progress on the project document (redesign M5 item 6).
 *
 * One `updateDoc` touching `onboarding` and `updatedAt` only. Every branch of the project `update`
 * rule that a wizard user can hold admits it: the legacy member branch (any field) and the
 * workspace editor branch (owner, admin, developer; `workspaceId` untouched). A translator or
 * viewer is refused, which is right: they do not set projects up.
 */
export async function updateProjectOnboarding(
  db: Firestore,
  projectId: string,
  onboarding: ProjectOnboarding,
): Promise<void> {
  await updateDoc(doc(db, 'projects', projectId), {
    onboarding: { step: onboarding.step, done: onboarding.done },
    updatedAt: serverTimestamp(),
  });
}
