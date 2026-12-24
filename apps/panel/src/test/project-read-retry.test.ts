/**
 * A missing project is an answer. Retrying it kept "Project not found" on its skeleton for the
 * default three attempts (about ten seconds in production, 2026-11-12).
 */
import { describe, expect, it } from 'vitest';
import { ProjectNotFoundError, retryProjectRead } from '@/lib/projects';

/** An error shaped as Firestore's: an `Error` carrying a `code`. */
function refused(code: string): Error {
  return Object.assign(new Error(code), { code });
}

describe('retryProjectRead', () => {
  it('does not retry a project that is missing or refused', () => {
    expect(retryProjectRead(0, new ProjectNotFoundError('p1'))).toBe(false);
    expect(retryProjectRead(0, refused('permission-denied'))).toBe(false);
    expect(retryProjectRead(0, refused('not-found'))).toBe(false);
  });

  it('control: a read that did not get through is retried three times, then given up', () => {
    const offline = refused('unavailable');
    expect(retryProjectRead(0, offline)).toBe(true);
    expect(retryProjectRead(2, offline)).toBe(true);
    expect(retryProjectRead(3, offline)).toBe(false);
  });
});
