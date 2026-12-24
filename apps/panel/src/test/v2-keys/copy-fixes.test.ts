/**
 * Item 4 follow-up: the section-7 copy fixes that live in shared helpers. Each v2 wording is
 * asserted next to a control that the old UI's default wording is unchanged.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  badgeFor,
  validateMapping,
  type MappingEntry,
  type MappingTarget,
} from '@/lib/import/mapping';
import { DuplicateKeyError } from '@/lib/keys';
import { describeEnqueueFailure } from '@/lib/mt';
import { saveFailureHint } from '@/v2/pages/keys/save-failure';
import { humanReason } from '@/v2/pages/keys/translate/plan';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

const coded = (code: string) =>
  Object.assign(new Error('Missing or insufficient permissions.'), { code });

describe('saveFailureHint', () => {
  it('names a next step for each failure, and never prints the raw message', () => {
    expect(saveFailureHint(coded('permission-denied'))).toBe(
      'Your role cannot edit these strings. Ask an admin for access.',
    );
    expect(saveFailureHint(coded('unauthenticated'))).toBe(
      'You are signed out. Sign in again, then retry.',
    );
    expect(saveFailureHint(coded('unavailable'))).toBe('Check your connection and try again.');
    expect(saveFailureHint(new Error('boom'))).toBe('Check your connection and try again.');
    expect(saveFailureHint(coded('permission-denied'))).not.toContain('insufficient');
  });

  it('keeps a product-worded duplicate-name error and adds its fix', () => {
    expect(saveFailureHint(new DuplicateKeyError('app.title'))).toBe(
      'A key named app.title already exists in this project. Pick another name.',
    );
  });
});

describe('validateMapping wording', () => {
  const entry = (index: number, header: string, target: MappingTarget): MappingEntry => ({
    index,
    header,
    sampleValue: '',
    target,
    badge: badgeFor(target),
  });
  const keyOnly: MappingEntry[] = [entry(0, 'key', { kind: 'key' })];
  const project = { sourceLocale: 'en', locales: ['tr'] };
  const messages = (wording?: 'v1' | 'v2') =>
    validateMapping(keyOnly, project, wording).map((p) => p.message);

  it('v2 says "language"', () => {
    expect(messages('v2')).toContain(
      'No column is mapped to a language. Pick at least one language column to import.',
    );
    expect(messages('v2').join(' ')).not.toMatch(/locale/);
  });

  it('control: the old UI keeps "locale"', () => {
    expect(messages()).toContain(
      'No column is mapped to a locale. Pick at least one locale column to import.',
    );
  });

  it('v2 names an unknown language column without "locales"', () => {
    const entries: MappingEntry[] = [...keyOnly, entry(1, 'fr', { kind: 'locale', locale: 'fr' })];
    const v2 = validateMapping(entries, project, 'v2').map((p) => p.message);
    expect(v2).toContain(
      "fr is not one of this project's languages. Add it in Settings, or ignore the column.",
    );
    expect(validateMapping(entries, project).map((p) => p.message)).toContain(
      "fr is not one of this project's locales. Add it in Settings, or ignore the column.",
    );
  });
});

describe('describeEnqueueFailure v2 wording', () => {
  const codes = [
    'functions/unauthenticated',
    'functions/permission-denied',
    'functions/invalid-argument',
    'functions/not-found',
    'functions/resource-exhausted',
    'functions/internal',
  ];

  it('says "did not start", with no "queued", no constant and no raw detail', () => {
    for (const code of codes) {
      const text = describeEnqueueFailure(coded(code), 'Auto translation', 'v2');
      expect(text).toMatch(/^Auto translation did not start because /);
      expect(text).not.toMatch(/queued|FUNCTIONS_REGION|firebase|insufficient/);
      expect(text.split(/(?<=[.!?])\s+(?=[A-Z])/).length).toBeLessThanOrEqual(2);
    }
  });

  it('control: the default wording is the old one', () => {
    expect(describeEnqueueFailure(coded('functions/not-found'), 'Auto translation')).toMatch(
      /FUNCTIONS_REGION/,
    );
  });
});

describe('the Keys cell tooltip reason', () => {
  it('turns a stored engine refusal into product words', () => {
    const stored =
      'no engine in google > deepl can translate a plural key into ar — google: cannot produce an ICU plural for ar';
    expect(humanReason('no-engine', stored)).toBe('Plural forms needed');
    expect(humanReason('failed', 'placeholder {name} missing')).toBe(
      'Placeholders did not come back intact',
    );
  });
});
