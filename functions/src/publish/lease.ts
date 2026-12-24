/**
 * One publish or rollback at a time per project.
 *
 * `publishProject` picks `max + 1` from what it reads and writes the manifest with no precondition,
 * so two runs that overlap can both succeed and leave the OLDER version's manifest live (v6 written
 * after v7). A lease on the project document, taken and released in transactions, makes the second
 * run refuse instead. It expires on its own, so a run that dies holding it blocks the project for
 * at most `PUBLISH_LEASE_MS`.
 */
import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { PublishError } from './errors';

/** Longer than the 540 s the publish callables may run. */
export const PUBLISH_LEASE_MS = 10 * 60 * 1000;

/** `details.reason` on the refusal, so callers can say "busy" without parsing a sentence. */
export const PUBLISH_BUSY_REASON = 'publish-in-progress';

export async function withPublishLease<T>(
  db: Firestore,
  projectId: string,
  run: () => Promise<T>,
  nowMs: () => number = Date.now,
): Promise<T> {
  const ref = db.doc(`projects/${projectId}`);
  const owner = randomUUID();
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    // A missing project is the run's own error to report, with its own wording.
    if (!snapshot.exists) return;
    const held = snapshot.get('publishLease') as { expiresAt?: Timestamp } | undefined;
    if (held?.expiresAt !== undefined && held.expiresAt.toMillis() > nowMs()) {
      throw new PublishError(
        'aborted',
        'Another publish or rollback of this project is running. Try again in a few minutes.',
        { reason: PUBLISH_BUSY_REASON },
      );
    }
    tx.update(ref, {
      publishLease: { owner, expiresAt: Timestamp.fromMillis(nowMs() + PUBLISH_LEASE_MS) },
    });
  });
  try {
    return await run();
  } finally {
    // A release that fails must not turn a finished run into an error or hide the run's own error;
    // the lease then expires by itself.
    await db
      .runTransaction(async (tx) => {
        const snapshot = await tx.get(ref);
        if (snapshot.exists && snapshot.get('publishLease.owner') === owner) {
          tx.update(ref, { publishLease: FieldValue.delete() });
        }
      })
      .catch((error: unknown) => {
        console.error('publish lease release failed', projectId, error);
      });
  }
}

export function isPublishBusy(error: unknown): boolean {
  return error instanceof PublishError && error.details?.reason === PUBLISH_BUSY_REASON;
}
