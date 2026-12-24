/**
 * The workspace activity feed (`activity/{id}`, server-only in the rules), written by the server
 * paths that already know something happened: a publish, a rollback, a bulk translation finishing,
 * and (item 5a) a recorded import and a membership change. Lane G; Home reads it
 * (`apps/panel/src/lib/workspace-home.ts` `fetchActivity`).
 *
 * Shape: `{workspaceId, projectId?, actor, type, payload, at}` ({@link ActivityDoc}). `payload`
 * always carries `summary` and, when the actor has a membership address, `actorName`: the two
 * fields Home's row prints ("Cem published Cobalt v9", the Home artboard's own wording), plus the
 * event's numbers. A membership change has no `projectId`.
 *
 * ONLY FOR A WORKSPACE PROJECT: a project without `workspaceId` has no feed to write to, and the
 * rules could never show the entry to anyone. AND NEVER IN THE WAY: the event it records has
 * already happened (a release is live the moment its manifest lands), so a failed activity write is
 * reported and swallowed; it can never fail or undo the publish, rollback or run it describes.
 *
 * Free of `firebase-functions`, like everything below the callable boundary, so the emulator
 * suites (`rules-tests/`, `functions/test/__integration__/`) run the real code.
 */

import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  activitySummary,
  actorNameFromEmail,
  type ActivityDoc,
  type ActivityType,
} from '@locapush/shared';

// The vocabulary moved to `@locapush/shared` in item 5a so Home can fall back to the same sentences;
// re-exported so the server's callers keep one import.
export { activitySummary, actorNameFromEmail, type ActivityType };

/** A detail value: the event's own facts (a version, a count, a name, locale codes). */
export type ActivityDetail = string | number | boolean | string[];

export interface ActivityInput {
  projectId: string;
  /** The uid that did it. */
  actor: string;
  type: ActivityType;
  /** The event's own facts (version, counts). `actorName` and `summary` are added here. */
  details: Record<string, ActivityDetail>;
}

/** An event that belongs to a workspace and to no project: a membership change (item 5a). */
export interface WorkspaceActivityInput {
  workspaceId: string;
  actor: string;
  type: ActivityType;
  details: Record<string, ActivityDetail>;
  /**
   * The actor's short name when it cannot be read from their membership at write time (it is
   * read from `workspaces/{ws}/members/{actor}` otherwise).
   */
  actorName?: string;
}

async function actorNameIn(db: Firestore, workspaceId: string, uid: string): Promise<string> {
  const member = await db.doc(`workspaces/${workspaceId}/members/${uid}`).get();
  const email: unknown = member.get('email');
  return typeof email === 'string' ? actorNameFromEmail(email) : '';
}

async function writeEntry(
  db: Firestore,
  entry: { workspaceId: string; projectId?: string; actor: string; type: ActivityType },
  details: Record<string, ActivityDetail>,
  actorName: string,
  projectName: string,
): Promise<string> {
  const doc: Omit<ActivityDoc, 'at'> = {
    ...entry,
    payload: {
      ...details,
      ...(actorName === '' ? {} : { actorName }),
      summary: activitySummary(entry.type, projectName, details),
    },
  };
  const ref = db.collection('activity').doc();
  await ref.set({ ...doc, at: FieldValue.serverTimestamp() });
  return ref.id;
}

/**
 * Write one activity entry for a workspace project. Returns the new document id, or `null` when
 * the project has no workspace (or the write failed, which is logged, never thrown).
 */
export async function recordActivity(db: Firestore, input: ActivityInput): Promise<string | null> {
  try {
    const project = await db.doc(`projects/${input.projectId}`).get();
    const workspaceId: unknown = project.get('workspaceId');
    if (typeof workspaceId !== 'string' || workspaceId === '') return null;
    const name: unknown = project.get('name');
    const projectName = typeof name === 'string' && name !== '' ? name : input.projectId;
    const actorName = await actorNameIn(db, workspaceId, input.actor);
    return await writeEntry(
      db,
      { workspaceId, projectId: input.projectId, actor: input.actor, type: input.type },
      input.details,
      actorName,
      projectName,
    );
  } catch (error) {
    console.error('recordActivity: the activity entry was not written', {
      projectId: input.projectId,
      type: input.type,
      error: String(error),
    });
    return null;
  }
}

/**
 * Write one workspace-level entry (no `projectId`): a membership change. Same contract as
 * {@link recordActivity}: the change it describes has already committed, so a failure is logged
 * and swallowed and never fails the callable that made the change.
 */
export async function recordWorkspaceActivity(
  db: Firestore,
  input: WorkspaceActivityInput,
): Promise<string | null> {
  try {
    const actorName = input.actorName ?? (await actorNameIn(db, input.workspaceId, input.actor));
    return await writeEntry(
      db,
      { workspaceId: input.workspaceId, actor: input.actor, type: input.type },
      input.details,
      actorName,
      '',
    );
  } catch (error) {
    console.error('recordWorkspaceActivity: the activity entry was not written', {
      workspaceId: input.workspaceId,
      type: input.type,
      error: String(error),
    });
    return null;
  }
}
