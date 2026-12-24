/**
 * The token half of the callable's access check, and (Item 1) which documents it reads.
 *
 * The membership half is proved against the emulator in `rules-tests/publish.test.ts` and
 * `test/__integration__/workspaces.test.ts`. What is tested here is everything that can be decided
 * from the token alone -- and, deliberately, that a caller failing any of those conditions never
 * reaches a PROJECT document at all: the stub below throws if anything but `config/auth` (the
 * configured allow-list, read only for an address the hard lock refuses) is consulted, so "the
 * domain check runs before the project read" is measured rather than asserted.
 */

import { describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { ALLOWED_EMAIL_PATTERN } from '@locapush/shared';
import { assertProjectMember } from '../../src/publish/membership';
import { isPublishError } from '../../src/publish/errors';

/** A Firestore holding exactly `docs`, recording every path read. */
function fakeDb(docs: Record<string, Record<string, unknown>>, reads: string[] = []): Firestore {
  return {
    doc(path: string) {
      reads.push(path);
      const data = docs[path];
      return {
        get: () =>
          Promise.resolve({
            exists: data !== undefined,
            data: () => data,
            get: (field: string) => data?.[field],
          }),
      };
    },
  } as unknown as Firestore;
}

/**
 * A Firestore that fails the test if anything but the allow-list configuration is read. (An
 * address the hard lock refuses may still be admitted by `config/auth`, so that one read is the
 * check itself; it is absent here, which is "nobody extra".)
 */
const unreachableDb = {
  doc(path: string) {
    if (path === 'config/auth') return { get: () => Promise.resolve({ exists: false }) };
    throw new Error(
      `Firestore read ${path} for a caller that should have been refused on the token.`,
    );
  },
} as unknown as Firestore;

/** Project p1 in workspace ws1, where u1 is a developer. */
const membershipExists = fakeDb({
  'projects/p1': { workspaceId: 'ws1' },
  'workspaces/ws1/members/u1': { role: 'developer', locales: [] },
});

/** Project p1 in ws1; `stranger` holds ONLY the legacy project document. */
const noMembership = fakeDb({
  'projects/p1': { workspaceId: 'ws1' },
  'projects/p1/members/stranger': { role: 'admin', email: 'stranger@locapush.com' },
});

async function refusal(action: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await action();
  } catch (error) {
    if (!isPublishError(error)) throw error;
    return { code: error.code, message: error.message };
  }
  throw new Error('Expected the caller to be refused, but the check passed.');
}

describe('ALLOWED_EMAIL_PATTERN', () => {
  it('accepts an address in the allowed domain', () => {
    expect(ALLOWED_EMAIL_PATTERN.test('cem@locapush.com')).toBe(true);
  });

  it('REFUSES a lookalike domain that merely starts with the allowed one', () => {
    // The finding `firestore.rules` records: `evil@locapush.com.attacker.com` is a
    // domain an attacker can own, and an unanchored pattern admits it. This test
    // is the reason the pattern is anchored; loosening it turns this red.
    expect(ALLOWED_EMAIL_PATTERN.test('evil@locapush.com.attacker.com')).toBe(false);
  });

  it('refuses a second @, which is how a local part would swallow the domain', () => {
    expect(ALLOWED_EMAIL_PATTERN.test('a@evil.com@locapush.com')).toBe(false);
  });

  it('treats the dot as a dot, not as any character', () => {
    expect(ALLOWED_EMAIL_PATTERN.test('someone@locapushXcom')).toBe(false);
  });

  it('refuses another domain entirely', () => {
    expect(ALLOWED_EMAIL_PATTERN.test('someone@gmail.com')).toBe(false);
  });
});

describe('assertProjectMember', () => {
  it('refuses a caller with no auth as unauthenticated, not permission-denied', () => {
    // The panel branches on this: `unauthenticated` means "sign in again",
    // `permission-denied` means "signing in again will not help".
    return refusal(() => assertProjectMember(unreachableDb, 'p1', undefined)).then((error) => {
      expect(error.code).toBe('unauthenticated');
    });
  });

  it('refuses an unverified email address without reading Firestore', async () => {
    const error = await refusal(() =>
      assertProjectMember(unreachableDb, 'p1', {
        uid: 'u1',
        email: 'cem@locapush.com',
        emailVerified: false,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('refuses an out-of-domain address without reading Firestore', async () => {
    const error = await refusal(() =>
      assertProjectMember(unreachableDb, 'p1', {
        uid: 'u1',
        email: 'someone@gmail.com',
        emailVerified: true,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('refuses the lookalike domain without reading Firestore', async () => {
    const error = await refusal(() =>
      assertProjectMember(unreachableDb, 'p1', {
        uid: 'u1',
        email: 'evil@locapush.com.attacker.com',
        emailVerified: true,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('refuses a token with no email claim at all', async () => {
    const error = await refusal(() =>
      assertProjectMember(unreachableDb, 'p1', {
        uid: 'u1',
        email: undefined,
        emailVerified: true,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('accepts an address whose case differs, because domains are case-insensitive', async () => {
    const caller = { uid: 'u1', email: 'Cem@Locapush.COM', emailVerified: true };
    await expect(assertProjectMember(membershipExists, 'p1', caller)).resolves.toEqual(caller);
  });

  it('refuses an in-domain caller whose only membership is the legacy document (Item 1)', async () => {
    const error = await refusal(() =>
      assertProjectMember(noMembership, 'p1', {
        uid: 'stranger',
        email: 'stranger@locapush.com',
        emailVerified: true,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('never reads the legacy membership document: only the project and the workspace member', async () => {
    const reads: string[] = [];
    const db = fakeDb(
      {
        'projects/p1': { workspaceId: 'ws1' },
        'workspaces/ws1/members/u1': { role: 'viewer', locales: [] },
      },
      reads,
    );
    await assertProjectMember(db, 'p1', {
      uid: 'u1',
      email: 'u1@locapush.com',
      emailVerified: true,
    });
    expect(reads).toEqual(['projects/p1', 'workspaces/ws1/members/u1']);
  });

  it('refuses everybody on a project with no workspaceId, a member of every workspace or not', async () => {
    const db = fakeDb({
      'projects/p1': { name: 'not bootstrapped' },
      'projects/p1/members/u1': { role: 'admin' },
      'workspaces/ws1/members/u1': { role: 'owner', locales: [] },
    });
    const error = await refusal(() =>
      assertProjectMember(db, 'p1', { uid: 'u1', email: 'u1@locapush.com', emailVerified: true }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('refuses a membership whose role is not one of the five', async () => {
    const db = fakeDb({
      'projects/p1': { workspaceId: 'ws1' },
      'workspaces/ws1/members/u1': { role: 'superuser', locales: [] },
    });
    const error = await refusal(() =>
      assertProjectMember(db, 'p1', { uid: 'u1', email: 'u1@locapush.com', emailVerified: true }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('hands back the identity it verified, so the uid written to the release is that one', async () => {
    const caller = { uid: 'u1', email: 'cem@locapush.com', emailVerified: true };
    await expect(assertProjectMember(membershipExists, 'p1', caller)).resolves.toBe(caller);
  });
});
