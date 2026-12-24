import { describe, expect, it } from 'vitest';
import { authorizeIdentity, parseEnqueuePayload } from '../src/mt/enqueue';

describe('authorizeIdentity', () => {
  const member = { uid: 'u1', emailVerified: true, email: 'cem@locapush.com' };

  it('accepts a verified address in the allowed domain', () => {
    // The control. Without it every refusal below could be a broken fixture
    // rather than a working check.
    expect(authorizeIdentity(member)).toBeUndefined();
  });

  it('refuses an unauthenticated call', () => {
    expect(authorizeIdentity(undefined)).toBe('unauthenticated');
  });

  it('refuses an unverified address', () => {
    expect(authorizeIdentity({ ...member, emailVerified: false })).toBe('email-unverified');
  });

  it('refuses a lookalike domain', () => {
    // The whole reason the rules' pattern is anchored: this is a domain an
    // attacker can register. An unanchored check admits it.
    expect(authorizeIdentity({ ...member, email: 'evil@locapush.com.attacker.com' })).toBe(
      'domain-not-allowed',
    );
    expect(authorizeIdentity({ ...member, email: 'evil@notlocapush.com' })).toBe(
      'domain-not-allowed',
    );
    expect(authorizeIdentity({ ...member, email: 'a@locapush.com@evil.com' })).toBe(
      'domain-not-allowed',
    );
  });

  it('refuses a missing address', () => {
    expect(authorizeIdentity({ ...member, email: undefined })).toBe('domain-not-allowed');
  });

  it('accepts the allowed domain in any case, as the rules do', () => {
    expect(authorizeIdentity({ ...member, email: 'Cem@LocaPush.COM' })).toBeUndefined();
  });
});

describe('parseEnqueuePayload', () => {
  const cell = { keyId: 'app.home.title', locale: 'tr', reason: 'empty' };

  it('accepts what planMachineTranslation produces', () => {
    const parsed = parseEnqueuePayload({ projectId: 'p1', cells: [cell] });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.cells).toEqual([cell]);
  });

  it('refuses a project id that is a path', () => {
    // A document id, not a path: `p1/keys/x` would address something else
    // entirely once it is concatenated into a reference.
    expect(parseEnqueuePayload({ projectId: 'p1/keys/x', cells: [cell] }).ok).toBe(false);
    expect(parseEnqueuePayload({ projectId: '', cells: [cell] }).ok).toBe(false);
  });

  it('refuses a key id that is not a key name', () => {
    expect(
      parseEnqueuePayload({ projectId: 'p1', cells: [{ ...cell, keyId: '../../x' }] }).ok,
    ).toBe(false);
    expect(
      parseEnqueuePayload({ projectId: 'p1', cells: [{ ...cell, keyId: 'App.Home' }] }).ok,
    ).toBe(false);
  });

  it('refuses a reason outside the two the queue understands', () => {
    expect(
      parseEnqueuePayload({ projectId: 'p1', cells: [{ ...cell, reason: 'because' }] }).ok,
    ).toBe(false);
  });

  it('accepts a per-action provider override, and refuses a name nothing implements', () => {
    const withProvider = parseEnqueuePayload({
      projectId: 'p1',
      cells: [cell],
      provider: 'claude',
    });
    expect(withProvider.ok).toBe(true);
    if (withProvider.ok) expect(withProvider.value.provider).toBe('claude');

    // Absent is the ordinary case and means "use the project's setting"; the
    // field is left off rather than set to undefined, because Firestore rejects
    // an undefined value outright.
    const without = parseEnqueuePayload({ projectId: 'p1', cells: [cell] });
    expect(without.ok).toBe(true);
    if (without.ok) expect('provider' in without.value).toBe(false);

    // Every engine the chain knows is accepted, not just Claude: an override
    // names ONE engine and that engine may be any of them.
    for (const name of ['google', 'deepl', 'claude']) {
      expect(parseEnqueuePayload({ projectId: 'p1', cells: [cell], provider: name }).ok).toBe(true);
    }

    // A name nothing can construct must be refused HERE. Accepting it would put
    // it on a queue document, where it would next be read inside a scheduled
    // function with nobody watching. ('google' was this example until it became
    // an engine.)
    expect(parseEnqueuePayload({ projectId: 'p1', cells: [cell], provider: 'googel' }).ok).toBe(
      false,
    );
    expect(parseEnqueuePayload({ projectId: 'p1', cells: [cell], provider: 7 }).ok).toBe(false);
  });

  it('refuses an empty, absent or oversized cell list', () => {
    expect(parseEnqueuePayload({ projectId: 'p1', cells: [] }).ok).toBe(false);
    expect(parseEnqueuePayload({ projectId: 'p1' }).ok).toBe(false);
    expect(parseEnqueuePayload('nope').ok).toBe(false);
    const tooMany = Array.from({ length: 20_001 }, () => cell);
    expect(parseEnqueuePayload({ projectId: 'p1', cells: tooMany }).ok).toBe(false);
  });
});
