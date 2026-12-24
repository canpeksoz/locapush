/**
 * `chainReadiness`, the half of the machine-translation card that is about credentials.
 *
 * WHY IT IS TESTED WITH AN INJECTED LOOKUP. The real one reads `SECRETS_WITH_A_VERSION`, which is
 * empty in this build and correctly so — production has no machine-translation credential. Every
 * `configured` branch would therefore be unreachable, and the screen test could only ever exercise
 * the all-missing case. A branch nobody has run is not a branch that works; this file runs them.
 */

import { describe, expect, it } from 'vitest';
import type { MtCredentialState, MtProvider } from '@locapush/shared';
import { chainReadiness, describeEngine } from '@/routes/settings/mt-readiness';

/** A lookup that answers from a table, so a test states the deployment it is about. */
function lookup(table: Partial<Record<MtProvider, MtCredentialState>>) {
  return (provider: MtProvider): MtCredentialState => table[provider] ?? 'missing-secret';
}

const FULL_CHAIN: readonly MtProvider[] = ['google', 'deepl', 'claude'];

describe('chainReadiness', () => {
  it('describes today: nothing configured, and google unknowable', () => {
    const readiness = chainReadiness(FULL_CHAIN, lookup({ google: 'unknown-here' }));

    expect(readiness.noneConfigured).toBe(true);
    expect(readiness.anyUnknown).toBe(true);
    expect(readiness.pluralBlockedBy.map((engine) => engine.provider)).toEqual(['claude']);
    expect(readiness.engines.map((engine) => engine.secret)).toEqual([
      null,
      'DEEPL_API_KEY',
      'ANTHROPIC_API_KEY',
    ]);
  });

  it('stops blaming the credential once the plural engine has one', () => {
    const readiness = chainReadiness(
      FULL_CHAIN,
      lookup({ google: 'unknown-here', claude: 'configured' }),
    );

    expect(readiness.noneConfigured).toBe(false);
    // DeepL is still missing, but DeepL cannot produce a plural either way, so the plural
    // consequence must disappear. Offering a fix that fixes nothing is the failure here.
    expect(readiness.pluralBlockedBy).toEqual([]);
  });

  it('does not treat an unknowable engine as a configured one', () => {
    // THE CONTROL. `unknown-here` is not evidence of readiness; a card that counted it as one
    // would report a deployment with no credentials at all as ready to translate.
    const readiness = chainReadiness(['google'], lookup({ google: 'unknown-here' }));

    expect(readiness.noneConfigured).toBe(true);
    expect(readiness.anyUnknown).toBe(true);
  });

  it('reports a chain that names an engine twice once per position, not once per engine', () => {
    // `resolveMtProviderChain` de-duplicates before this is called, so this is defence in depth:
    // the list rendered on screen is this array, and a silently collapsed chain would misdescribe
    // the order cells are offered in.
    const readiness = chainReadiness(['deepl', 'deepl'], lookup({}));
    expect(readiness.engines).toHaveLength(2);
  });
});

describe('describeEngine', () => {
  it('names the secret in the missing case, so the reader knows what to set', () => {
    const [claude] = chainReadiness(['claude'], lookup({})).engines;
    expect(claude).toBeDefined();
    if (claude === undefined) return;
    expect(describeEngine(claude)).toContain('ANTHROPIC_API_KEY');
    expect(describeEngine(claude)).toContain('skipped');
  });

  it('says what it did not check, rather than implying it did', () => {
    const [google] = chainReadiness(['google'], lookup({ google: 'unknown-here' })).engines;
    expect(google).toBeDefined();
    if (google === undefined) return;
    const sentence = describeEngine(google);
    expect(sentence).toContain('no API key to check');
    expect(sentence).toContain('cannot see either');
    // It must not read as a verdict in either direction.
    expect(sentence).not.toMatch(/\bis configured\b|\bhas a version\b/);
  });
});
