/**
 * Company domains (ruling 2026-11-09): the domain and name validation the panel's form and
 * the `registerCompany` callable share, the Owner-only capability, and the invite check.
 *
 * Every refusal is paired with an admission of the nearest valid input, so a validator that
 * refused everything (or nothing) cannot pass.
 */

import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_TYPES,
  activitySummary,
  ALLOWED_EMAIL_DOMAIN,
  canManageCompanies,
  canViewCompanies,
  checkCompanyDomain,
  checkCompanyName,
  isInvitableEmail,
  MAX_COMPANY_NAME_LENGTH,
  PUBLIC_MAIL_DOMAINS,
  WORKSPACE_ROLES,
  type WorkspaceRole,
} from '../src/index';

describe('checkCompanyDomain', () => {
  it('admits a bare domain, trimmed and lowercased', () => {
    expect(checkCompanyDomain('harbor.studio', [])).toEqual({ ok: true, domain: 'harbor.studio' });
    expect(checkCompanyDomain('  Harbor.Studio ', [])).toEqual({
      ok: true,
      domain: 'harbor.studio',
    });
    expect(checkCompanyDomain('mail.northwind.co', [])).toEqual({
      ok: true,
      domain: 'mail.northwind.co',
    });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [undefined, 'empty'],
    [42, 'empty'],
    ['@harbor.studio', 'not-a-domain'],
    ['ana@harbor.studio', 'not-a-domain'],
    ['https://harbor.studio', 'not-a-domain'],
    ['harbor.studio/', 'not-a-domain'],
    ['harbor studio', 'not-a-domain'],
    ['localhost', 'not-a-domain'],
    ['-harbor.studio', 'not-a-domain'],
    ['harbor..studio', 'not-a-domain'],
  ])('refuses %j as %s', (raw, problem) => {
    const check = checkCompanyDomain(raw, []);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.problem).toBe(problem);
      expect(check.message.length).toBeGreaterThan(10);
    }
  });

  it('refuses the built-in domain, in any case', () => {
    for (const raw of [ALLOWED_EMAIL_DOMAIN, ALLOWED_EMAIL_DOMAIN.toUpperCase()]) {
      const check = checkCompanyDomain(raw, []);
      expect(check).toMatchObject({ ok: false, problem: 'built-in' });
    }
    // Paired control: a subdomain of it is a different domain and is admitted.
    expect(checkCompanyDomain(`studio.${ALLOWED_EMAIL_DOMAIN}`, []).ok).toBe(true);
  });

  it('refuses every public mail provider, including the five named in the decision', () => {
    for (const named of ['gmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'hotmail.com']) {
      expect(PUBLIC_MAIL_DOMAINS).toContain(named);
    }
    for (const provider of PUBLIC_MAIL_DOMAINS) {
      expect(checkCompanyDomain(provider, [])).toMatchObject({
        ok: false,
        problem: 'public-provider',
      });
      expect(checkCompanyDomain(provider.toUpperCase(), [])).toMatchObject({
        problem: 'public-provider',
      });
    }
    // Paired control: a company that merely contains a provider's name is not one.
    expect(checkCompanyDomain('gmail.com.harbor.studio', []).ok).toBe(true);
  });

  it('refuses a duplicate, case-insensitively, and admits it when the list does not hold it', () => {
    expect(checkCompanyDomain('HARBOR.studio', ['harbor.studio'])).toMatchObject({
      ok: false,
      problem: 'duplicate',
    });
    expect(checkCompanyDomain('harbor.studio', ['northwind.co']).ok).toBe(true);
  });
});

describe('checkCompanyName', () => {
  it('trims and collapses whitespace', () => {
    expect(checkCompanyName('  Harbor   Studio ')).toEqual({ ok: true, name: 'Harbor Studio' });
  });

  it('refuses an empty or over-long name; admits the longest allowed', () => {
    expect(checkCompanyName('').ok).toBe(false);
    expect(checkCompanyName('   ').ok).toBe(false);
    expect(checkCompanyName(null).ok).toBe(false);
    expect(checkCompanyName('x'.repeat(MAX_COMPANY_NAME_LENGTH + 1)).ok).toBe(false);
    expect(checkCompanyName('x'.repeat(MAX_COMPANY_NAME_LENGTH)).ok).toBe(true);
  });
});

describe('canManageCompanies / canViewCompanies', () => {
  const TABLE: readonly [WorkspaceRole, boolean, boolean][] = [
    ['owner', true, true],
    ['admin', false, true],
    ['developer', false, false],
    ['translator', false, false],
    ['viewer', false, false],
  ];

  it('covers every role', () => {
    expect(TABLE.map(([role]) => role)).toEqual([...WORKSPACE_ROLES]);
  });

  it.each(TABLE)('%s: manage %s, view %s', (role, manage, view) => {
    expect(canManageCompanies(role)).toBe(manage);
    expect(canViewCompanies(role)).toBe(view);
  });
});

describe('isInvitableEmail', () => {
  it('admits the built-in domain with nothing registered', () => {
    expect(isInvitableEmail(`mert@${ALLOWED_EMAIL_DOMAIN}`, [])).toBe(true);
    expect(isInvitableEmail(`Mert@LOCAPUSH.COM`, [])).toBe(true);
  });

  it('admits a registered company, and refuses it before registration (paired)', () => {
    expect(isInvitableEmail('ana@harbor.studio', [])).toBe(false);
    expect(isInvitableEmail('ana@harbor.studio', ['harbor.studio'])).toBe(true);
  });

  it('refuses lookalikes, a second @ and a missing local part', () => {
    const registered = ['harbor.studio'];
    expect(isInvitableEmail('ana@harbor.studio.attacker.com', registered)).toBe(false);
    expect(isInvitableEmail('ana@sub.harbor.studio', registered)).toBe(false);
    expect(isInvitableEmail('a@b@harbor.studio', registered)).toBe(false);
    expect(isInvitableEmail('@harbor.studio', registered)).toBe(false);
    expect(isInvitableEmail(`evil@${ALLOWED_EMAIL_DOMAIN}.attacker.com`, registered)).toBe(false);
    expect(isInvitableEmail(null, registered)).toBe(false);
  });
});

describe('company activity', () => {
  it('both types are in the vocabulary and read as a sentence', () => {
    expect(ACTIVITY_TYPES).toContain('company.registered');
    expect(ACTIVITY_TYPES).toContain('company.removed');
    expect(
      activitySummary('company.registered', '', {
        companyName: 'Harbor Studio',
        domain: 'harbor.studio',
      }),
    ).toBe('registered Harbor Studio (harbor.studio)');
    expect(
      activitySummary('company.removed', '', {
        companyName: 'Harbor Studio',
        domain: 'harbor.studio',
      }),
    ).toBe('removed Harbor Studio (harbor.studio)');
  });
});
