/**
 * The configurable allow-list. The hard lock (`auth-domain.ts`) is tested in
 * `allowed-domain.test.ts` and is untouched; this file tests the ADDITIONAL admission and, above
 * all, that the anchoring attacks the hard lock was built against do not get back in through it.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ALLOWED_EMAIL_DOMAINS,
  effectiveAllowedDomains,
  emailDomain,
  isAllowedEmailFor,
  isValidDomain,
} from '../src/auth-config';
import { ALLOWED_EMAIL_DOMAIN } from '../src/auth-domain';

describe('the default', () => {
  it('is the hard-locked domain and nothing else', () => {
    expect(DEFAULT_ALLOWED_EMAIL_DOMAINS).toEqual([ALLOWED_EMAIL_DOMAIN]);
    expect(effectiveAllowedDomains(undefined)).toEqual(['locapush.com']);
  });

  it('admits exactly what the hard lock admits when nothing is configured', () => {
    const none = effectiveAllowedDomains(undefined);
    expect(isAllowedEmailFor('cem@locapush.com', none)).toBe(true);
    expect(isAllowedEmailFor('CEM@LOCAPUSH.COM', none)).toBe(true);
    expect(isAllowedEmailFor('ana@harbor.studio', none)).toBe(false);
  });
});

describe('effectiveAllowedDomains', () => {
  it('appends well-formed configured domains after the hard-locked one, once each', () => {
    expect(effectiveAllowedDomains(['harbor.studio', 'northwind.co', 'harbor.studio'])).toEqual([
      'locapush.com',
      'harbor.studio',
      'northwind.co',
    ]);
  });

  it('drops entries the rules would never match rather than repairing them', () => {
    expect(
      effectiveAllowedDomains(['Harbor.Studio', ' x.co', '@x.co', 'x', 42, null, 'a..b', '-a.co']),
    ).toEqual(['locapush.com']);
  });

  it('ignores a value that is not a list', () => {
    expect(effectiveAllowedDomains('harbor.studio')).toEqual(['locapush.com']);
  });
});

describe('isAllowedEmailFor — the anchoring attacks', () => {
  const opened = effectiveAllowedDomains(['harbor.studio']);

  it('admits a configured domain', () => {
    expect(isAllowedEmailFor('ana@harbor.studio', opened)).toBe(true);
    expect(isAllowedEmailFor('Ana@Harbor.Studio', opened)).toBe(true);
  });

  it('refuses a lookalike that merely starts with a configured domain', () => {
    expect(isAllowedEmailFor('evil@harbor.studio.attacker.com', opened)).toBe(false);
    expect(isAllowedEmailFor('evil@locapush.com.attacker.com', opened)).toBe(false);
  });

  it('refuses a subdomain, which is a different domain', () => {
    expect(isAllowedEmailFor('evil@x.harbor.studio', opened)).toBe(false);
  });

  it('refuses a second @ and an empty local part', () => {
    expect(isAllowedEmailFor('a@evil.com@harbor.studio', opened)).toBe(false);
    expect(isAllowedEmailFor('@harbor.studio', opened)).toBe(false);
  });

  it('refuses absent and non-string addresses', () => {
    expect(isAllowedEmailFor(undefined, opened)).toBe(false);
    expect(isAllowedEmailFor(null, opened)).toBe(false);
  });
});

describe('helpers', () => {
  it('emailDomain splits exactly like the rules', () => {
    expect(emailDomain('a@B.co')).toBe('b.co');
    expect(emailDomain('a@b@c.co')).toBeUndefined();
    expect(emailDomain('nodomain')).toBeUndefined();
    expect(emailDomain('a@')).toBeUndefined();
  });

  it('isValidDomain', () => {
    expect(isValidDomain('locapush.com')).toBe(true);
    expect(isValidDomain('a-b.c.io')).toBe(true);
    expect(isValidDomain('LOCAPUSH.COM')).toBe(false);
    expect(isValidDomain('localhost')).toBe(false);
  });
});
