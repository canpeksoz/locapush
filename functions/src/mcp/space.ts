/**
 * A person's own Locapush space, `workspaces/mcp-{uid}` (`docs/mcp-design.md` section 6).
 *
 * Created with create-only writes inside one transaction, so two clients approving at the same
 * moment end with one space, not two.
 */
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { MCP_SPACE_PREFIX, type WorkspaceMemberDoc } from '@locapush/shared';

export function ownSpaceId(uid: string): string {
  return `${MCP_SPACE_PREFIX}${uid}`;
}

export async function ensureOwnSpace(
  db: Firestore,
  person: { uid: string; email: string; name?: string },
  now: Date = new Date(),
): Promise<string> {
  const wsId = ownSpaceId(person.uid);
  const wsRef = db.doc(`workspaces/${wsId}`);
  const memberRef = wsRef.collection('members').doc(person.uid);
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(wsRef);
    if (existing.exists) return;
    const at = Timestamp.fromDate(now);
    const label = person.name?.trim() || person.email.split('@')[0] || 'My';
    tx.create(wsRef, {
      name: `${label}'s apps`,
      slug: wsId,
      createdAt: at,
      createdBy: person.uid,
      memberUids: [person.uid],
    });
    const member: WorkspaceMemberDoc = {
      role: 'owner',
      locales: [],
      invitedBy: person.uid,
      joinedAt: at,
      lastActiveAt: null,
      email: person.email.toLowerCase(),
    };
    tx.create(memberRef, member);
  });
  return wsId;
}
