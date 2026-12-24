import { describe, expect, it } from 'vitest';

import type { MemberWrite } from '../src/members';
import {
  addMemberWrites,
  memberUidsAfterAdd,
  memberUidsAfterRemove,
  removeMemberWrites,
} from '../src/members';

const PROJECT = 'p1';
const OWNER = 'owner-uid';
const NEWCOMER = 'newcomer-uid';

const memberPath = `projects/${PROJECT}/members/${NEWCOMER}`;
const projectPath = `projects/${PROJECT}`;

/** The array a write pair stores on the project, so a test can read it without casting. */
function storedMemberUids(write: MemberWrite | undefined): unknown {
  return write?.data?.['memberUids'];
}

describe('memberUidsAfterAdd', () => {
  it('appends a new uid at the end and leaves the existing order alone', () => {
    expect(memberUidsAfterAdd(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
    expect(memberUidsAfterAdd([], 'a')).toEqual(['a']);
  });

  it('is idempotent: adding a uid that is already there changes nothing', () => {
    expect(memberUidsAfterAdd(['a', 'b'], 'b')).toEqual(['a', 'b']);
    expect(memberUidsAfterAdd(memberUidsAfterAdd(['a'], 'b'), 'b')).toEqual(['a', 'b']);
  });

  it('does not mutate the array it was given', () => {
    const current: readonly string[] = Object.freeze(['a']);
    expect(() => memberUidsAfterAdd(current, 'b')).not.toThrow();
    expect(current).toEqual(['a']);
  });
});

describe('memberUidsAfterRemove', () => {
  it('removes the uid and preserves the order of the rest', () => {
    expect(memberUidsAfterRemove(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
  });

  it('removes every occurrence, so a duplicated index heals', () => {
    expect(memberUidsAfterRemove(['a', 'b', 'a'], 'a')).toEqual(['b']);
  });

  it('is idempotent: removing a uid that is absent changes nothing', () => {
    expect(memberUidsAfterRemove(['a', 'b'], 'zz')).toEqual(['a', 'b']);
    expect(memberUidsAfterRemove([], 'zz')).toEqual([]);
  });

  it('does not mutate the array it was given', () => {
    const current: readonly string[] = Object.freeze(['a', 'b']);
    expect(() => memberUidsAfterRemove(current, 'a')).not.toThrow();
    expect(current).toEqual(['a', 'b']);
  });
});

describe('addMemberWrites', () => {
  const input = {
    projectId: PROJECT,
    uid: NEWCOMER,
    email: 'newcomer@locapush.com',
    role: 'editor',
    currentMemberUids: [OWNER],
  } as const;

  it('returns exactly two writes: the membership document, then the project index', () => {
    const writes = addMemberWrites(input);
    expect(writes).toHaveLength(2);
    expect(writes.map((write) => [write.kind, write.path])).toEqual([
      ['set', memberPath],
      ['update', projectPath],
    ]);
  });

  it('writes role and email to the membership document, which owns them', () => {
    const [member] = addMemberWrites(input);
    expect(member?.data).toEqual({ role: 'editor', email: 'newcomer@locapush.com' });
  });

  it('sends the complete new array, not a partial one and not an arrayUnion sentinel', () => {
    const [, project] = addMemberWrites(input);
    expect(project?.data).toEqual({ memberUids: [OWNER, NEWCOMER] });
    expect(storedMemberUids(project)).toBeInstanceOf(Array);
  });

  it('still returns both writes when the uid is already a member', () => {
    const writes = addMemberWrites({ ...input, currentMemberUids: [OWNER, NEWCOMER] });
    expect(writes).toHaveLength(2);
    expect(writes[1]?.data).toEqual({ memberUids: [OWNER, NEWCOMER] });
  });
});

describe('removeMemberWrites', () => {
  const input = {
    projectId: PROJECT,
    uid: NEWCOMER,
    currentMemberUids: [OWNER, NEWCOMER],
  } as const;

  it('returns exactly two writes: the membership document, then the project index', () => {
    const writes = removeMemberWrites(input);
    expect(writes).toHaveLength(2);
    expect(writes.map((write) => [write.kind, write.path])).toEqual([
      ['delete', memberPath],
      ['update', projectPath],
    ]);
  });

  it('carries no data on the delete and the complete shortened array on the project', () => {
    const [member, project] = removeMemberWrites(input);
    expect(member?.data).toBeUndefined();
    expect(project?.data).toEqual({ memberUids: [OWNER] });
  });

  it('still returns both writes when the uid was never a member', () => {
    const writes = removeMemberWrites({ ...input, currentMemberUids: [OWNER] });
    expect(writes).toHaveLength(2);
    expect(writes[1]?.data).toEqual({ memberUids: [OWNER] });
  });
});

describe('the add/remove round trip', () => {
  it('ends at the array it started from', () => {
    const start = [OWNER];
    const added = memberUidsAfterAdd(start, NEWCOMER);
    const [, addProject] = addMemberWrites({
      projectId: PROJECT,
      uid: NEWCOMER,
      email: 'newcomer@locapush.com',
      role: 'viewer',
      currentMemberUids: start,
    });
    expect(storedMemberUids(addProject)).toEqual(added);
    expect(added).toEqual([OWNER, NEWCOMER]);

    const [, removeProject] = removeMemberWrites({
      projectId: PROJECT,
      uid: NEWCOMER,
      currentMemberUids: added,
    });
    expect(storedMemberUids(removeProject)).toEqual(start);
  });
});
