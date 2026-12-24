import { describe, expect, it } from 'vitest';
import {
  CAN_TRANSLATE,
  DEFAULT_MT_PROVIDER,
  DEFAULT_MT_PROVIDER_CHAIN,
  MT_PROVIDERS,
  cannotTranslate,
  chainKeyTypeCapability,
  engineKeyTypeCapability,
  isMtProvider,
  legacyMtProviderFault,
  mtChainCandidates,
  plainTextCapability,
  pluralCategoriesExceedSource,
  providerCapability,
  resolveMtProviderChain,
  supportsBatchLifecycle,
  unavailableProvider,
  type MtCapability,
  type MtCapabilityQuery,
  type MtChainSkip,
  type MtProvider,
  type TranslationBatchProvider,
  type TranslationProvider,
  type TranslationResult,
} from '../src/index';

describe('isMtProvider', () => {
  it('accepts every member of the union and nothing else', () => {
    for (const provider of MT_PROVIDERS) expect(isMtProvider(provider)).toBe(true);
    // The point of the check: a name that arrives over the wire and names no
    // implementation must be refused at the callable, not discovered inside a
    // scheduled function at 3am. 'google' was the example here until it became an
    // engine, which is exactly the drift this list exists to catch.
    expect(isMtProvider('googel')).toBe(false);
    expect(isMtProvider('Claude')).toBe(false);
    expect(isMtProvider(undefined)).toBe(false);
    expect(isMtProvider(1)).toBe(false);
  });
});

describe('supportsBatchLifecycle', () => {
  const restLike: TranslationProvider = {
    name: 'claude',
    capabilities: () => Promise.resolve(CAN_TRANSLATE),
    translate: () => Promise.resolve([]),
  };

  const jobLike: TranslationBatchProvider = {
    ...restLike,
    submit: () => Promise.resolve('job'),
    hasFinished: () => Promise.resolve(true),
    collect: () => Promise.resolve((async function* (): AsyncGenerator<TranslationResult> {})()),
  };

  it('separates a one-call provider from a job-based one', () => {
    expect(supportsBatchLifecycle(restLike)).toBe(false);
    expect(supportsBatchLifecycle(jobLike)).toBe(true);
  });

  it('is not satisfied by half a lifecycle', () => {
    // Structural, so a provider cannot claim a lifecycle it did not implement --
    // and a half-implemented one must read as a one-call provider rather than be
    // polled through a `collect` that does not exist.
    const half: TranslationProvider = {
      name: jobLike.name,
      capabilities: () => Promise.resolve(CAN_TRANSLATE),
      translate: () => Promise.resolve([]),
      submit: () => Promise.resolve('job'),
      hasFinished: () => Promise.resolve(true),
    } as TranslationProvider;
    expect(supportsBatchLifecycle(half)).toBe(false);
  });
});

describe('resolveMtProviderChain', () => {
  it('defaults to google, deepl, claude — in that order', () => {
    // THE ORDER IS THE CONFIGURATION, so this asserts the whole array rather
    // than membership: a `toContain` check would pass for a chain that tried
    // Claude first and billed Anthropic for everything.
    expect(resolveMtProviderChain({})).toEqual(['google', 'deepl', 'claude']);
    expect(resolveMtProviderChain({})).toEqual(DEFAULT_MT_PROVIDER_CHAIN);
  });

  it('collapses an override to a chain of exactly one, whatever else is set', () => {
    // An override that fell through to another engine would make
    // `providerOverride` a lie and would record a provider nobody asked for.
    expect(
      resolveMtProviderChain({
        override: 'claude',
        projectChain: ['google', 'deepl'],
      }),
    ).toEqual(['claude']);
  });

  it('reads the project chain when there is no override', () => {
    expect(resolveMtProviderChain({ projectChain: ['deepl', 'claude'] })).toEqual([
      'deepl',
      'claude',
    ]);
  });

  it('drops names it cannot construct and collapses repeats, keeping the order', () => {
    expect(
      resolveMtProviderChain({
        projectChain: ['googel', 'deepl', 'claude', 'deepl', 42, null, 'claude'],
      }),
    ).toEqual(['deepl', 'claude']);
  });

  it('falls back to the default rather than translating nothing when a chain sanitises to empty', () => {
    // A typo must not silently switch machine translation off.
    expect(resolveMtProviderChain({ projectChain: ['nonsense'] })).toEqual(
      DEFAULT_MT_PROVIDER_CHAIN,
    );
    expect(resolveMtProviderChain({ projectChain: [] })).toEqual(DEFAULT_MT_PROVIDER_CHAIN);
    expect(resolveMtProviderChain({ projectChain: ['nonsense', 7] })).toEqual(
      DEFAULT_MT_PROVIDER_CHAIN,
    );
  });

  it('has no level left that reads the deleted single-engine field', () => {
    // THE DELETION, ASSERTED FROM THE OUTSIDE. `ProjectDoc.mtProvider` is gone
    // (product owner, 2026-09-11) and a resolver that still read it would be
    // invisible to a typed test, because a document carrying the field is
    // exactly the untyped case. So this passes the shape the OLD code read and
    // proves it changes nothing: the chain is the default, not `['deepl']`.
    const legacy: { projectChain?: readonly unknown[] } = JSON.parse(
      '{"projectDefault":"deepl"}',
    ) as { projectChain?: readonly unknown[] };
    expect(resolveMtProviderChain(legacy)).toEqual(DEFAULT_MT_PROVIDER_CHAIN);
  });
});

describe('pluralCategoriesExceedSource', () => {
  it('is true exactly when the target needs a form the source does not have', () => {
    // The arithmetic the whole chain exists for. Arabic has six CLDR categories,
    // English two; German has the same two as English; Japanese has fewer.
    expect(pluralCategoriesExceedSource('en', 'ar')).toBe(true);
    expect(pluralCategoriesExceedSource('en', 'pl')).toBe(true);
    expect(pluralCategoriesExceedSource('en', 'de')).toBe(false);
    expect(pluralCategoriesExceedSource('en', 'ja')).toBe(false);
    // NOT SYMMETRIC, which is the half that a careless implementation gets
    // wrong: translating out of Arabic into English throws forms away, and
    // throwing away is something a text API can do.
    expect(pluralCategoriesExceedSource('ar', 'en')).toBe(false);
  });
});

describe('plainTextCapability', () => {
  const text: MtCapabilityQuery = { sourceLocale: 'en', targetLocale: 'ar', type: 'text' };

  it('says yes to a text key, including one going somewhere with six plural forms', () => {
    // A `text` key has no plural structure to lose, so the target's CLDR
    // categories are irrelevant to it. This is the case that must NOT be caught
    // by the plural rule -- refusing it would route every string in the project
    // to the one engine that costs money.
    expect(plainTextCapability(text).can).toBe(true);
  });

  it('refuses every plural, and gives DIFFERENT reasons for the two different facts', () => {
    const invent = plainTextCapability({ ...text, type: 'plural' });
    const preserve = plainTextCapability({ ...text, targetLocale: 'de', type: 'plural' });

    expect(invent.can).toBe(false);
    expect(preserve.can).toBe(false);
    // The distinction is the point, and comparing the two strings is what makes
    // this test able to fail: a `plainTextCapability` that returned one blanket
    // refusal would pass every `can === false` assertion above and lose the fact
    // that only ONE of these is permanent. `en -> ar` names the missing forms.
    expect(invent.reason).not.toBe(preserve.reason);
    expect(invent.reason).toContain('cannot invent');
    expect(invent.reason).toContain('few');
    expect(preserve.reason).toContain('braces');
    expect(preserve.reason).not.toContain('cannot invent');
    // `en -> de` was expected to become CAN_TRANSLATE when the placeholder
    // protection layer landed. It landed on 2026-09-11 (`functions/src/mt/protect.ts`)
    // and this branch stayed refused, so the reason has to SAY that rather than
    // read like a layer nobody built: a sentinel is guaranteed to survive, not to
    // stay put, and a reordered ICU skeleton files one category's message under
    // another and still passes `validateTranslation`. A future flip has to delete
    // this assertion, which is the point of it.
    expect(preserve.reason).toContain('sentinel protection does not fix it');
  });
});

describe('engineKeyTypeCapability', () => {
  const plural: MtCapabilityQuery = { sourceLocale: 'en', targetLocale: 'ar', type: 'plural' };
  const text: MtCapabilityQuery = { ...plural, type: 'text' };

  it('gives the character engines exactly the plain-text answer, word for word', () => {
    // NOT `can === false`. This is the assertion that stops the switch from
    // drifting into a second copy of the rule: `plainTextCapability` is the rule,
    // and both character engines must return ITS answer -- including which of the
    // two different reasons it chose -- rather than a refusal of their own that
    // happens to agree today.
    for (const engine of ['google', 'deepl'] as const) {
      expect(engineKeyTypeCapability(engine, plural)).toEqual(plainTextCapability(plural));
      expect(engineKeyTypeCapability(engine, { ...plural, targetLocale: 'de' })).toEqual(
        plainTextCapability({ ...plural, targetLocale: 'de' }),
      );
    }
  });

  it('is the only engine-to-rule mapping there is, and Claude is the one that can write a plural', () => {
    // The whole reason the chain ends in Claude. A mutation that returned
    // CAN_TRANSLATE for everything, or refused everything, fails here rather
    // than somewhere in the worker at 3am.
    expect(engineKeyTypeCapability('claude', plural).can).toBe(true);
    expect(engineKeyTypeCapability('google', plural).can).toBe(false);
    expect(engineKeyTypeCapability('deepl', plural).can).toBe(false);
  });

  it('says yes to a text key for every engine in the union', () => {
    // Including a text key going into a six-form locale: a `text` key has no
    // plural structure to lose, and refusing it would route every string in the
    // project to the one engine that costs money.
    for (const engine of MT_PROVIDERS) expect(engineKeyTypeCapability(engine, text).can).toBe(true);
  });
});

describe('chainKeyTypeCapability', () => {
  const plural: MtCapabilityQuery = { sourceLocale: 'en', targetLocale: 'ar', type: 'plural' };

  it('is yes as soon as ONE engine in the chain can do it', () => {
    expect(chainKeyTypeCapability(DEFAULT_MT_PROVIDER_CHAIN, plural).can).toBe(true);
    // Order does not matter to the answer, only membership -- which is what makes
    // it safe for the panel to state before the worker has routed anything.
    expect(chainKeyTypeCapability(['claude', 'google'], plural).can).toBe(true);
  });

  it('refuses a plural for a chain of character engines and names EVERY one of them', () => {
    // The product owner's example, stated in the product: with the chain at
    // google, deepl, claude and no Anthropic credential, every plural key is
    // unroutable. The credential half is not knowable here; the arithmetic half
    // is, and this is it.
    const verdict = chainKeyTypeCapability(['google', 'deepl'], plural);
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('google > deepl');
    // Both engines, not just the first: a reason that stopped at the first
    // refusal would tell somebody to fix an engine that was never the problem.
    expect(verdict.reason).toContain('google: ');
    expect(verdict.reason).toContain('deepl: ');
    expect(verdict.reason).toContain('ar');
  });

  it('says no, not yes, for an empty chain', () => {
    // The fail-open reading of a loop that never ran. `resolveMtProviderChain`
    // cannot produce one, but a caller holding a list it built itself can.
    const verdict = chainKeyTypeCapability([], { ...plural, type: 'text' });
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('no engine to ask');
  });

  it('says yes to a text key for the chain that refuses its plurals', () => {
    // The control on the test above: the same chain, the same locale, and a
    // different answer -- so the refusal measures the key TYPE and not the chain.
    expect(chainKeyTypeCapability(['google', 'deepl'], { ...plural, type: 'text' }).can).toBe(true);
  });
});

describe('legacyMtProviderFault', () => {
  it('says nothing about a project document that does not carry the field', () => {
    expect(legacyMtProviderFault({ mtProviderChain: ['claude'] })).toBeUndefined();
    expect(legacyMtProviderFault({})).toBeUndefined();
    expect(legacyMtProviderFault(undefined)).toBeUndefined();
  });

  it('refuses a document that still carries it, and says what to do about it', () => {
    const fault = legacyMtProviderFault({ mtProvider: 'deepl' });
    expect(fault).toBeDefined();
    // The value is echoed: which engine the project had chosen is the thing
    // whoever fixes this needs, and it is about to be deleted.
    expect(fault).toContain('"deepl"');
    expect(fault).toContain('mtProvider');
    // And the fix, in the words of the field that replaces it. A refusal that
    // does not say what to do is a dead end.
    expect(fault).toContain('mtProviderChain');
  });

  it('describes a non-string value by its type rather than stringifying it', () => {
    // `String({})` is `[object Object]`, which tells the person fixing it
    // nothing about what is actually on the document.
    const fault = legacyMtProviderFault({ mtProvider: { name: 'deepl' } });
    expect(fault).toContain('type object');
    expect(fault).not.toContain('[object Object]');
  });
});

describe('DEFAULT_MT_PROVIDER', () => {
  it('is what a QUEUE document with no engine means, and is not the head of the chain', () => {
    // Two constants, deliberately different: this one is a statement about
    // documents already in the database (a cell submitted before
    // `MtQueueDoc.provider` existed was translated by Claude), and the chain is
    // what new work is offered to. Collapsing them would rewrite the meaning of
    // every queue document written before 2026-09-11.
    expect(DEFAULT_MT_PROVIDER).toBe('claude');
    expect(DEFAULT_MT_PROVIDER_CHAIN[0]).not.toBe(DEFAULT_MT_PROVIDER);
  });
});

/* -------------------------------------------------------------------------- */
/* The chain                                                                   */
/* -------------------------------------------------------------------------- */

/** A provider that answers exactly what it is told to, and counts being asked. */
function fakeProvider(
  name: MtProvider,
  answer: (query: MtCapabilityQuery) => MtCapability | Promise<never>,
): TranslationProvider & { asked: number } {
  return {
    name,
    asked: 0,
    capabilities(query: MtCapabilityQuery): Promise<MtCapability> {
      (this as { asked: number }).asked += 1;
      return Promise.resolve(answer(query));
    },
    translate: () => Promise.resolve([]),
  };
}

/** Walk a whole chain and report what it decided, in order. */
async function walk(
  chain: readonly TranslationProvider[],
  query: MtCapabilityQuery,
): Promise<{ chosen: MtProvider | undefined; skipped: MtChainSkip[] }> {
  const skipped: MtChainSkip[] = [];
  for await (const step of mtChainCandidates(chain, query)) {
    if (step.usable === undefined) skipped.push(step.skipped);
    else return { chosen: step.usable.name, skipped };
  }
  return { chosen: undefined, skipped };
}

describe('providerCapability', () => {
  const query: MtCapabilityQuery = { sourceLocale: 'en', targetLocale: 'tr', type: 'text' };

  it('reads an unconfigured engine off `unavailable` without asking it anything', async () => {
    const verdict = await providerCapability(unavailableProvider('deepl', 'DEEPL_API_KEY'), query);
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('DEEPL_API_KEY');
  });

  it('gets the same NO from an unconfigured engine’s own capabilities method', async () => {
    // `providerCapability` reads `unavailable` first and never reaches this, so
    // nothing else in the suite covers it -- measured 2026-09-11, an
    // `unavailableProvider` whose `capabilities` answered YES passed every other
    // test in this file. It matters because the two fields must not be able to
    // disagree: a caller that asks the method directly, instead of going through
    // the chain, has to be told the same thing.
    const provider = unavailableProvider('google', 'GCLOUD_PROJECT');
    const verdict = await provider.capabilities({
      sourceLocale: 'en',
      targetLocale: 'tr',
      type: 'text',
    });
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toBe(provider.unavailable?.reason);
  });

  it('treats an engine that cannot SAY what it supports as a no, not as a yes', async () => {
    // The unreachable-catalogue case, and the one where a wrong default is
    // expensive: reading "I could not check" as yes sends an Arabic plural to an
    // engine nobody has heard from, and the cell spends its whole retry budget
    // finding out.
    const broken = fakeProvider('google', () => Promise.reject(new Error('ENOTFOUND')));
    const verdict = await providerCapability(broken, query);
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('ENOTFOUND');
    expect(verdict.reason).toContain('google');
  });

  it('passes a yes straight through', async () => {
    const ok = fakeProvider('claude', () => CAN_TRANSLATE);
    expect((await providerCapability(ok, query)).can).toBe(true);
  });
});

describe('mtChainCandidates', () => {
  /**
   * THE FAKES DELIBERATELY DISAGREE WITH EACH OTHER.
   *
   * A chain test whose providers all support everything proves no skipping: the
   * first entry always wins and the walk would pass with the loop body deleted.
   * These three are shaped like the real ones -- two character engines that
   * refuse plurals and cover different locales, and one that takes anything --
   * so which engine answers actually depends on the query.
   */
  function characterEngine(name: MtProvider, locales: readonly string[]) {
    return fakeProvider(name, (query) => {
      const plural = plainTextCapability(query);
      if (!plural.can) return plural;
      return locales.includes(query.targetLocale)
        ? CAN_TRANSLATE
        : cannotTranslate(`${name} does not translate into ${query.targetLocale}`);
    });
  }

  it('takes the first engine that can do the job, and skips the ones that cannot', async () => {
    const chain = [
      characterEngine('google', ['tr']),
      characterEngine('deepl', ['tr', 'de']),
      fakeProvider('claude', () => CAN_TRANSLATE),
    ];

    // Google covers Turkish, so it answers and nothing else is consulted.
    await expect(
      walk(chain, { sourceLocale: 'en', targetLocale: 'tr', type: 'text' }),
    ).resolves.toEqual({ chosen: 'google', skipped: [] });
  });

  it('skips past an engine that does not have the locale, and says why', async () => {
    const chain = [
      characterEngine('google', ['tr']),
      characterEngine('deepl', ['de']),
      fakeProvider('claude', () => CAN_TRANSLATE),
    ];
    const walked = await walk(chain, { sourceLocale: 'en', targetLocale: 'de', type: 'text' });
    expect(walked.chosen).toBe('deepl');
    expect(walked.skipped).toEqual([
      { provider: 'google', reason: 'google does not translate into de' },
    ]);
  });

  it('routes a plural past every character engine to the one that can write the language', async () => {
    // THE REASON THE CHAIN EXISTS. Same chain, same locale, same everything
    // except `type` -- and a different engine answers. A test that only ever
    // asked for `text` would pass with the plural rule deleted.
    const chain = [
      characterEngine('google', ['ar']),
      characterEngine('deepl', ['ar']),
      fakeProvider('claude', () => CAN_TRANSLATE),
    ];
    const query = { sourceLocale: 'en', targetLocale: 'ar' } as const;

    expect((await walk(chain, { ...query, type: 'text' })).chosen).toBe('google');

    const plural = await walk(chain, { ...query, type: 'plural' });
    expect(plural.chosen).toBe('claude');
    expect(plural.skipped.map((skip) => skip.provider)).toEqual(['google', 'deepl']);
    for (const skip of plural.skipped) expect(skip.reason).toContain('cannot invent');
  });

  it('reports NOTHING usable rather than pretending, when no engine can serve', async () => {
    // The cells this produces stay pending; the worker counts them and logs
    // every reason. An implementation that returned the last engine anyway would
    // send an Arabic plural to DeepL and fail the cell on validation.
    const chain = [characterEngine('google', ['ar']), characterEngine('deepl', ['ar'])];
    const walked = await walk(chain, { sourceLocale: 'en', targetLocale: 'ar', type: 'plural' });
    expect(walked.chosen).toBeUndefined();
    expect(walked.skipped).toHaveLength(2);
  });

  it('asks no engine it did not have to — the walk is lazy', async () => {
    // NOT AN OPTIMISATION NOTE. Asking an engine what it supports can be an
    // HTTPS call to a list-languages endpoint; an eager implementation would
    // make two of them per group, per project, every five minutes, and throw
    // both answers away.
    const first = characterEngine('google', ['tr']);
    const second = characterEngine('deepl', ['tr']);
    const third = fakeProvider('claude', () => CAN_TRANSLATE);

    await walk([first, second, third], { sourceLocale: 'en', targetLocale: 'tr', type: 'text' });
    expect(first.asked).toBe(1);
    expect(second.asked).toBe(0);
    expect(third.asked).toBe(0);

    // And the control: when the first one CANNOT serve, the second really is
    // asked -- so the zero above measures laziness and not a broken fake.
    await walk([first, second, third], { sourceLocale: 'en', targetLocale: 'ar', type: 'text' });
    expect(second.asked).toBe(1);
  });

  it('skips an engine whose capability check throws instead of taking the run down', async () => {
    const chain = [
      fakeProvider('google', () => Promise.reject(new Error('catalogue unreachable'))),
      fakeProvider('claude', () => CAN_TRANSLATE),
    ];
    const walked = await walk(chain, { sourceLocale: 'en', targetLocale: 'tr', type: 'text' });
    expect(walked.chosen).toBe('claude');
    expect(walked.skipped[0]?.reason).toContain('catalogue unreachable');
  });
});
