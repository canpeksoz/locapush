/**
 * The seam between "a machine translation was asked for" and "an engine produced
 * one".
 *
 * WHY THIS IS A SEAM AND NOT A PLUGIN FRAMEWORK — AND WHY IT NOW NEGOTIATES
 * CAPABILITY ANYWAY. At 55 locales the real project is roughly 600k characters —
 * a few dollars on any engine. Google Cloud Translation is about $20 per million
 * characters and charges per target language, so it is not cheaper than Sonnet at
 * this scale either. None of that justifies a registry or a plugin loader, and
 * there still is not one: the engines are a closed union and an exhaustive
 * switch.
 *
 * What DID turn out to need capability negotiation is not money, it is PLURALS,
 * and the reason is arithmetic rather than architecture. English source has two
 * CLDR categories; Arabic target has six. A text translation API is a function
 * from one string to one string — it cannot invent the four forms that are not
 * in its input, whatever prompt you wrap around it, because there is no prompt.
 * So "which engine translates this cell" stopped being one name per project on
 * 2026-09-11 and became an ORDERED CHAIN that asks each engine whether it can do
 * THIS request — see {@link MtCapabilityQuery} and {@link mtChainCandidates}.
 * The alternative was sending an Arabic plural to a character engine and letting
 * the worker's post-hoc ICU validation reject the broken string, which spends a
 * cell's whole retry budget to learn something that was knowable before the call.
 *
 * WHAT LIVES HERE AND WHAT DOES NOT. This module is types and pure functions. It
 * has no HTTP client, no Firestore, no clock — `@locapush/shared` is imported by both
 * the web SDK and firebase-admin and must stay dependency-free. The
 * implementations live in `functions/src/mt/providers/`, and so does every secret
 * they need, every list-languages call and every cache of one.
 *
 * WHAT A PROVIDER IS NOT ALLOWED TO DO, stated once here because it is the whole
 * argument for the shape below:
 *
 * - It never touches Firestore. Queue documents, `batchId`, `attempts`, the
 *   status writes and the history entries all stay in the worker. A provider
 *   that could write would be a provider that could corrupt the queue.
 * - It never decides whether a translation is acceptable. Placeholder and ICU
 *   validation happen AFTER it returns, in the worker, against
 *   `placeholdersMatch` and `validatePluralCategories`. A provider that cannot
 *   preserve them is rejected by that validation rather than special cased —
 *   see `docs/mt-providers.md`, which is where that sentence is load-bearing.
 * - It never retries on its own budget. `attempts` is the worker's, and a
 *   provider says only whether a second attempt COULD differ
 *   ({@link TranslationFailure.retryable}).
 */

import type { KeyType } from './firestore';
import type { MtUsageDelta } from './mt-usage';
import { pluralCategories, type PluralCategory } from './plural';

/**
 * The engines this system knows how to translate with.
 *
 * A union rather than a `string`, so a typo in a project document is a type
 * error at every reader instead of a provider lookup that fails at 3am inside a
 * scheduled function.
 */
export type MtProvider = 'google' | 'deepl' | 'claude';

/** Every member of {@link MtProvider}, for validating what arrives over the wire. */
export const MT_PROVIDERS: readonly MtProvider[] = ['google', 'deepl', 'claude'];

/**
 * The engine a QUEUE document means when it names none.
 *
 * `'claude'` because every queue document written before `MtQueueDoc.provider`
 * existed is a Claude document, and an absent value has to keep meaning exactly
 * what it already meant. This is NOT the default engine for new work — that is
 * {@link DEFAULT_MT_PROVIDER_CHAIN} — and the two are deliberately different
 * constants: this one is a statement about documents already in the database,
 * and changing it would rewrite their meaning.
 *
 * IT IS NO LONGER A STATEMENT ABOUT PROJECT DOCUMENTS. `ProjectDoc.mtProvider`
 * was deleted on 2026-09-11 (see {@link legacyMtProviderFault}); the only reader
 * left is the poll half of the worker, which needs an engine for a cell that was
 * submitted before the field that records one existed.
 */
export const DEFAULT_MT_PROVIDER: MtProvider = 'claude';

/** The field name the legacy single-engine setting had, quoted in every message about it. */
export const LEGACY_MT_PROVIDER_FIELD = 'mtProvider';

/**
 * Whether a project document still carries the deleted single-engine field, and
 * the sentence to say about it.
 *
 * FAIL LOUDLY RATHER THAN INTERPRET, decided by the product owner on
 * 2026-09-11 when the field was deleted: it affects zero projects, and
 * compatibility code with no users is code nobody dares touch later. The field
 * used to mean "this engine, ALONE". With the read path gone there are only two
 * things a reader could do with a document that still has it, and both are
 * wrong in the direction that costs money: ignore it, and a project that had
 * chosen DeepL alone quietly starts billing Google and Anthropic as well; honour
 * it, and the compatibility branch is back.
 *
 * So neither. Both readers refuse, and they refuse in the place each is visible:
 * the worker translates nothing for that project and logs it with the project id
 * (`runMtWorker`), and the panel says so on Settings and disables the bulk
 * translate button (`routes/settings/SettingsScreen.tsx`,
 * `routes/keys/BulkBar.tsx`). The worker alone would not be enough — a refusal
 * that exists only in a scheduled function's logs is the shape of failure this
 * repo has shipped thirteen times — and the panel alone would not be enough
 * either, because the queue is also written by the import lane and by key
 * creation, neither of which goes near the bulk bar.
 *
 * Takes `unknown` because the whole point is that no current type has this
 * field: a caller passes its `ProjectDoc` and TypeScript cannot help, which is
 * exactly why the check is a function with a test rather than a field read.
 */
export function legacyMtProviderFault(project: unknown): string | undefined {
  const value = (project as { mtProvider?: unknown } | null | undefined)?.mtProvider;
  if (value === undefined) return undefined;
  // A string is echoed; anything else is described by its type, because a
  // Firestore array or map rendered with `String(...)` reads as `[object
  // Object]` and tells the person fixing it nothing.
  const named = typeof value === 'string' ? `"${value}"` : `a value of type ${typeof value}`;
  return `this project document still carries the removed "${LEGACY_MT_PROVIDER_FIELD}" field (${named}). It used to mean "that engine, alone", and machine translation is refused rather than guessing: ignoring it would silently bill engines this project never chose. Delete the "${LEGACY_MT_PROVIDER_FIELD}" field from the project document, and set "mtProviderChain" to the engines this project should use — ${DEFAULT_MT_PROVIDER_CHAIN.join(', ')} is the default, and an absent list means exactly that.`;
}

/**
 * The ordered chain a project translates with unless it says otherwise.
 *
 * Decided by the product owner on 2026-09-11: Google Cloud Translation as the
 * default engine, DeepL API Free as the free backup, Claude retained. The ORDER
 * is the whole configuration — the first engine that is configured, supports the
 * target locale and supports the key type wins, and the rest are never called.
 *
 * CLAUDE IS LAST AND THAT IS LOAD-BEARING, not a ranking. It is the only engine
 * in the chain that declares plural capability and that needs no list-languages
 * call to know a locale, so it is the one that can answer when the others cannot:
 * an Arabic plural, a locale Google and DeepL do not carry, or a run where both
 * of their catalogue endpoints are unreachable. A chain that ends in a character
 * engine has cells it can never translate; a chain that ends in Claude does not.
 */
export const DEFAULT_MT_PROVIDER_CHAIN: readonly MtProvider[] = ['google', 'deepl', 'claude'];

/** Whether an unknown value names a provider this build can actually construct. */
export function isMtProvider(value: unknown): value is MtProvider {
  return typeof value === 'string' && (MT_PROVIDERS as readonly string[]).includes(value);
}

/**
 * The ORDERED CHAIN a cell is offered to, most specific first.
 *
 * THREE LEVELS, and each one exists because dropping it would change what a
 * document already in the database means:
 *
 * 1. `MtQueueDoc.providerOverride` — a bulk action that named an engine gets a
 *    chain of exactly ONE. An override that quietly fell through to another
 *    engine would make the field a lie and would record a provider nobody asked
 *    for; "translate this with Claude" has to mean Claude or nothing. The cost is
 *    stated in `docs/mt-providers.md`: an override whose engine cannot serve the
 *    cell cannot be routed at all, which is why the panel must say how many of
 *    the selected cells that is BEFORE the action runs — see
 *    {@link chainKeyTypeCapability}.
 * 2. `ProjectDoc.mtProviderChain` — the project's ordered list.
 * 3. {@link DEFAULT_MT_PROVIDER_CHAIN}.
 *
 * THERE WAS A FOURTH LEVEL AND IT IS GONE. `ProjectDoc.mtProvider` — one engine
 * per project, from before chains existed — was deleted on 2026-09-11 by the
 * product owner: it affected zero projects, and a compatibility branch with no
 * users is a branch nobody dares touch later. A document that still carries the
 * field is refused rather than interpreted; see {@link legacyMtProviderFault}.
 *
 * A STORED CHAIN IS SANITISED RATHER THAN TRUSTED: unknown names are dropped
 * (the field is a Firestore array, so a hand edit or an older writer can put
 * anything in it) and repeats are collapsed, because asking the same engine twice
 * asks a question already answered. A chain that sanitises to EMPTY falls through
 * to the default instead of translating nothing — a typo must not silently
 * switch machine translation off. The worker logs the chain it actually used, so
 * the difference is visible where it matters.
 */
export function resolveMtProviderChain(input: {
  /** `MtQueueDoc.providerOverride` — what this one bulk action asked for. */
  override?: MtProvider | undefined;
  /** `ProjectDoc.mtProviderChain` — the project's ordered list, as stored. */
  projectChain?: readonly unknown[] | undefined;
}): readonly MtProvider[] {
  if (input.override !== undefined) return [input.override];
  const stored = input.projectChain ?? [];
  const cleaned: MtProvider[] = [];
  for (const name of stored) {
    if (isMtProvider(name) && !cleaned.includes(name)) cleaned.push(name);
  }
  if (cleaned.length > 0) return cleaned;
  return DEFAULT_MT_PROVIDER_CHAIN;
}

/**
 * What identifies one translation, on the way out and on the way back.
 *
 * A result is matched to its request by this pair and NEVER by position: a
 * provider is free to answer in any order, and an engine that batches almost
 * certainly will. `${keyName}:${targetLocale}` is also exactly `mtQueueDocId`,
 * which is what lets the worker map a result onto its queue document without
 * the provider ever learning that queue documents exist.
 */
export interface TranslationRef {
  keyName: string;
  targetLocale: string;
}

/** One string to translate, and everything an engine may know about it. */
export interface TranslationRequest extends TranslationRef {
  /** The source string, as it stands in the project's source locale. */
  sourceText: string;
  /** `text` or `plural`; a plural's answer must be an ICU plural. */
  type: KeyType;
  /**
   * The placeholder NAMES the answer must still carry, in the order they first
   * appear in `sourceText`.
   *
   * Names, not `Placeholder` records: validation compares the SET of names
   * extracted from the source with the set in the answer, and a placeholder's
   * declared runtime type is never something an engine is told or asked about.
   */
  placeholders: readonly string[];
  /**
   * The CLDR categories `targetLocale` requires — the TARGET's, never the
   * source's. English needs `one` and `other`; Arabic needs six. Empty for a
   * `text` key.
   */
  pluralCategories: readonly PluralCategory[];
  /**
   * The key's description, as context a human translator would be given.
   *
   * Not in the product owner's literal field list; it is here because the Claude
   * path already sends it and dropping it would have been a behaviour change.
   * A provider may ignore it.
   */
  description: string;
}

/** Why one translation did not arrive, and whether asking again could help. */
export interface TranslationFailure {
  /** Recorded verbatim on the queue document's `error`, so it is read by a human. */
  message: string;
  /**
   * True when a SECOND ATTEMPT COULD DIFFER — a rate limit, an overloaded
   * server, a job that expired unprocessed, an answer that did not parse.
   *
   * False when the same request produces the same failure — a malformed
   * request, a refusal, an answer truncated by the output cap. The worker turns
   * this into `pending` or `failed`; the retry BUDGET stays the worker's.
   */
  retryable: boolean;
}

interface TranslationOutcome extends TranslationRef {
  /**
   * What the engine billed, if it reports it.
   *
   * Optional because not every engine bills in tokens — a per-character
   * provider has nothing to put here. A result that omits it contributes
   * nothing to `ProjectDoc.mtUsage`, which is the honest answer rather than a
   * zero that looks like a measurement.
   */
  usage?: MtUsageDelta;
}

/** A translation that arrived. It has NOT yet been validated; that is the worker's job. */
export interface TranslationSuccess extends TranslationOutcome {
  text: string;
  error?: undefined;
}

/** A translation that did not arrive. */
export interface TranslationRejection extends TranslationOutcome {
  text?: undefined;
  error: TranslationFailure;
}

/** One answer: a string, or the reason there is none. */
export type TranslationResult = TranslationSuccess | TranslationRejection;

/**
 * Why an engine cannot be used AT ALL, as opposed to why one request failed.
 *
 * THE DIFFERENCE IS THE WHOLE REASON THIS TYPE EXISTS. A
 * {@link TranslationFailure} is per request and costs an `attempts`; this is per
 * provider and costs nothing, because nothing was ever asked. A missing
 * credential is not a translation that went wrong — it is an engine that was
 * never there — and turning it into three failed attempts per cell would spend a
 * project's whole queue on a configuration problem and then need a human to
 * re-enqueue all of it.
 *
 * IT IS DATA, NOT A THROW, so a caller can ASK. {@link mtChainCandidates} reads
 * this to skip an engine and move to the next one; a thrown
 * error would have to be caught and classified to do the same, and a chain that
 * distinguishes "unconfigured" from "the API was down" by parsing a message is a
 * chain that will one day skip an engine that was merely rate limited.
 */
export interface ProviderUnavailable {
  /**
   * The credential it needs, under the name it has in Cloud Secret Manager —
   * `ANTHROPIC_API_KEY`, not "the Claude key". Settings shows this, and it must
   * be the string someone types into `firebase functions:secrets:set`.
   */
  readonly missingCredential: string;
  /** One line, in the words Settings shows and the worker logs. */
  readonly reason: string;
}

/* -------------------------------------------------------------------------- */
/* Capability: what an engine can do for ONE request, asked before the call     */
/* -------------------------------------------------------------------------- */

/**
 * What an engine is being asked whether it can do.
 *
 * DELIBERATELY NOT THE WHOLE {@link TranslationRequest}. The answer must be the
 * same for every cell with the same shape, because it is computed once per
 * (engine, source, target, key type) and reused for the whole group — the worker
 * submits one job per target locale and must not ask a question per cell, let
 * alone make a network call per cell. Anything that varies per string (how long
 * it is, which placeholders it carries) is therefore NOT here and is not
 * something an engine may refuse on: a string it mishandles comes back and is
 * rejected by the worker's validation, exactly as before.
 */
export interface MtCapabilityQuery {
  /** The project's source locale; every request in a run shares it. */
  readonly sourceLocale: string;
  /** The locale being translated INTO — the one whose CLDR categories decide a plural. */
  readonly targetLocale: string;
  /** `text` or `plural`. */
  readonly type: KeyType;
}

/** Whether an engine can serve a request, and if not, the line a human reads. */
export type MtCapability =
  | { readonly can: true; readonly reason?: undefined }
  | { readonly can: false; readonly reason: string };

/** The affirmative answer, as a value so every provider spells it the same way. */
export const CAN_TRANSLATE: MtCapability = { can: true };

/** The negative answer. The reason is logged and is the only explanation a skip ever gets. */
export function cannotTranslate(reason: string): MtCapability {
  return { can: false, reason };
}

/**
 * Whether the target locale needs plural forms the source locale does not have.
 *
 * The arithmetic the whole chain exists for: `en` has `one, other`; `ar` has all
 * six. Exported because it is the difference between "this engine would need to
 * INVENT forms" and "this engine would only need to preserve structure", and the
 * two are different problems with different owners — the first is unsolvable for
 * a text API, the second is what the ICU protection layer is being built to solve.
 */
export function pluralCategoriesExceedSource(sourceLocale: string, targetLocale: string): boolean {
  const source = new Set<PluralCategory>(pluralCategories(sourceLocale));
  return pluralCategories(targetLocale).some((category) => !source.has(category));
}

/**
 * The plural half of the capability answer for every engine that translates
 * PLAIN TEXT — Google and DeepL today.
 *
 * ONE FUNCTION FOR BOTH, so the two character engines cannot drift into
 * disagreeing about the same arithmetic, and so the ICU protection layer has ONE
 * place to flip rather than two files to find. It refuses every `plural` key and
 * gives two different reasons, because they are two different facts:
 *
 * - TARGET EXCEEDS SOURCE (`en` -> `ar`). Permanent. No wrapping, sentinel
 *   substitution or no-translate markup can produce a form that is not in the
 *   input; only an engine that can WRITE the language can. This one stays false
 *   for a character engine forever.
 * - TARGET DOES NOT EXCEED SOURCE (`en` -> `de`). The categories line up, and
 *   this is STILL REFUSED. It was the branch the placeholder protection layer
 *   was expected to turn into `CAN_TRANSLATE`; the layer landed in
 *   `functions/src/mt/protect.ts` on 2026-09-11 and it does not make this safe.
 *   Written out here rather than in a commit message, because the next person to
 *   read this will otherwise assume it was forgotten:
 *
 *   Sentinel protection guarantees that a token SURVIVES. It does not guarantee
 *   that the token stays where it was — the measurement that chose sentinels
 *   records the opposite, that Turkish and Arabic both reordered the sentence
 *   around them, which is exactly what a placeholder needs and exactly what an
 *   ICU skeleton cannot tolerate. Protect `{count, plural, one{` and `} other{`
 *   as sentinels and the string on the wire is fragment soup whose tokens the
 *   engine is free to re-order; restore it and the `one` message can be sitting
 *   under `other`. That answer has the right argument name, the right categories
 *   and the right placeholders, so `validateTranslation` PASSES it and ships a
 *   plural that reads the singular text for every number but one. `#` is worse
 *   again: it is not a placeholder, nothing checks it, and an engine that drops
 *   it ships a plural that never shows the number.
 *
 *   The sound way to do this is not protection at all — it is DECOMPOSITION:
 *   translate each category message on its own, never send the skeleton, and
 *   rebuild it with `buildIcuPlural` and the source's own argument name. That is
 *   a different design (one request stops being one string, which both character
 *   adapters are built around), it is unmeasured — the 2026-09-11 table probed
 *   whole sentences, not isolated category fragments — and flipping this one
 *   function would have the PANEL promise plural support for DeepL too, on a
 *   measurement nobody has taken of DeepL at all. So it stays refused, and the
 *   reason says which of the two facts it is.
 *
 * A `text` key is always yes here; whether its PLACEHOLDERS survive is not a
 * capability question, it is the worker's `placeholdersMatch` check after the
 * fact, and that separation is the load-bearing rule of `docs/mt-providers.md`.
 */
export function plainTextCapability(query: MtCapabilityQuery): MtCapability {
  if (query.type !== 'plural') return CAN_TRANSLATE;
  if (pluralCategoriesExceedSource(query.sourceLocale, query.targetLocale)) {
    const needed = pluralCategories(query.targetLocale).join(', ');
    const have = pluralCategories(query.sourceLocale).join(', ');
    return cannotTranslate(
      `cannot produce an ICU plural for ${query.targetLocale}: it needs ${needed}, and ${query.sourceLocale} carries only ${have} — a text translation API returns one string for one string and cannot invent the missing forms`,
    );
  }
  return cannotTranslate(
    `cannot produce ICU plural output for ${query.targetLocale}: an ICU message sent as plain text comes back with its braces and CLDR keywords translated, and sentinel protection does not fix it — a sentinel is guaranteed to survive but not to stay put, so a reordered skeleton would file one category's message under another and still pass validation`,
  );
}

/**
 * What an engine can do for one KEY TYPE, from arithmetic alone — no credential,
 * no catalogue, no network, no provider instance.
 *
 * THE ONE COPY OF THE KEY-TYPE RULE, and the reason it is keyed by the engine's
 * NAME rather than written on the provider. A provider instance only ever exists
 * inside `functions/`: it holds a secret, an HTTP client and a cached language
 * catalogue, none of which a browser has or should have. But the panel has to be
 * able to say how many of a selection's cells the chosen chain cannot take
 * BEFORE the bulk action runs — the product owner's ruling on the override,
 * 2026-09-11, "it must not be silent" — and the only way to do that without a
 * second copy of the rule is for the providers and the panel to call the SAME
 * function. So every provider's `capabilities` starts here and the panel calls
 * it directly; a mutation to this switch changes what the worker routes and what
 * the panel promises, together, which is what makes them impossible to drift.
 *
 * WHAT IT DELIBERATELY DOES NOT ANSWER, because neither is knowable in a
 * browser: whether the engine has a credential in this deployment, and whether
 * it carries the locale (read from the engine's own list-languages endpoint and
 * cached — `functions/src/mt/providers/catalog.ts`). So `can: true` here means
 * "nothing about this key type stops it", NOT "it will take the cell"; the worker
 * still asks the instance, which knows the other two facts. `can: false` here is
 * the stronger half and the one the panel states: it is arithmetic, so no
 * credential and no network call can turn it into a yes.
 */
export function engineKeyTypeCapability(
  engine: MtProvider,
  query: MtCapabilityQuery,
): MtCapability {
  switch (engine) {
    case 'google':
    case 'deepl':
      // The character engines, both through the one function, so they cannot
      // drift into disagreeing about the same arithmetic.
      return plainTextCapability(query);
    case 'claude':
      // The only engine that can WRITE the language, so it is the only one that
      // can produce a form its input does not contain. It needs no catalogue
      // call either, which is why it is last in the default chain.
      return CAN_TRANSLATE;
  }
}

/**
 * Whether ANY engine in a chain could serve this shape of request, and if not,
 * every engine's reason.
 *
 * "COULD", not "will" — see {@link engineKeyTypeCapability} for the two facts
 * this cannot know. It is the answer to the question the panel has to ask before
 * anything is queued, and to the one Settings answers for a whole project: with
 * the chain at google, deepl, claude and no Anthropic credential, every plural
 * key is unroutable, and the arithmetic half of that is visible from the chain
 * alone.
 *
 * The reason names EVERY engine and what each one said, in chain order, because
 * "no engine can do this" with no breakdown is a sentence nobody can act on: the
 * fix is to change the chain, and which engine to add depends on why each one
 * refused.
 */
export function chainKeyTypeCapability(
  chain: readonly MtProvider[],
  query: MtCapabilityQuery,
): MtCapability {
  const refusals: string[] = [];
  for (const engine of chain) {
    const verdict = engineKeyTypeCapability(engine, query);
    if (verdict.can) return CAN_TRANSLATE;
    refusals.push(`${engine}: ${verdict.reason}`);
  }
  // An empty chain cannot arrive from `resolveMtProviderChain`, which falls back
  // rather than returning one. It can arrive from a caller holding a list it
  // built itself, and answering `can: true` for "nobody said no" would be the
  // fail-open reading of an empty loop.
  if (refusals.length === 0) {
    return cannotTranslate('there is no engine to ask');
  }
  return cannotTranslate(
    `no engine in ${chain.join(' > ')} can translate a ${query.type} key into ${query.targetLocale} — ${refusals.join('; ')}`,
  );
}

/* -------------------------------------------------------------------------- */
/* The chain                                                                   */
/* -------------------------------------------------------------------------- */

/** One engine the chain passed over, and the line that says why. */
export interface MtChainSkip {
  readonly provider: MtProvider;
  readonly reason: string;
}

/** One step along the chain: an engine that can serve the request, or one that was skipped. */
export type MtChainStep =
  | { readonly usable: TranslationProvider; readonly skipped?: undefined }
  | { readonly usable?: undefined; readonly skipped: MtChainSkip };

/**
 * Can this engine serve this request, at this moment?
 *
 * THREE WAYS TO ANSWER NO AND ALL OF THEM ARE DATA. Unconfigured
 * ({@link ProviderUnavailable}), incapable ({@link MtCapability}), or unable to
 * say — a `capabilities` that throws is a list-languages endpoint that could not
 * be reached, and the honest verdict for an unknown capability is NO. Not yes:
 * that would send an Arabic plural to an engine nobody has heard from. Not fatal
 * either: the next engine in the chain is asked, and Claude answers without a
 * network call at all, so an unreachable catalogue costs a fall-through rather
 * than a stalled queue.
 *
 * Exported because the worker asks it twice — once to choose, and once more after
 * a call that threw, to find out whether the engine has just declared itself out
 * (a DeepL quota exhausted mid-run). That second question is what turns "the call
 * failed" into "the chain moves on" without the worker parsing an error message.
 */
export async function providerCapability(
  provider: TranslationProvider,
  query: MtCapabilityQuery,
): Promise<MtCapability> {
  if (provider.unavailable !== undefined) return cannotTranslate(provider.unavailable.reason);
  try {
    return await provider.capabilities(query);
  } catch (error) {
    return cannotTranslate(`could not read what ${provider.name} supports: ${String(error)}`);
  }
}

/**
 * Walk the chain, LAZILY, yielding each engine that can serve the request and
 * each one that cannot with its reason.
 *
 * LAZY IS THE POINT AND NOT AN OPTIMISATION. Asking an engine what it supports
 * can mean an HTTPS call to a list-languages endpoint; a chain that evaluated all
 * three every time would make two calls it never uses on every group of every
 * project of every five-minute run. A `for await` that stops at the first usable
 * engine asks exactly the engines it had to.
 *
 * A GENERATOR RATHER THAN "RETURN THE FIRST ONE THAT WORKS", because the caller
 * sometimes has to come back: an engine can pass every check and then discover
 * during the call that its quota is gone. The worker resumes this same iteration
 * instead of restarting the chain, so the engines already ruled out are not asked
 * again and cannot be chosen twice.
 *
 * It yields the skips as well as the candidates so the worker can log exactly why
 * each engine was passed over. A skip nobody can see is how "machine translation
 * is quietly doing nothing" happens.
 */
export async function* mtChainCandidates(
  chain: readonly TranslationProvider[],
  query: MtCapabilityQuery,
): AsyncGenerator<MtChainStep> {
  for (const provider of chain) {
    const verdict = await providerCapability(provider, query);
    if (verdict.can) yield { usable: provider };
    else yield { skipped: { provider: provider.name, reason: verdict.reason } };
  }
}

/**
 * THE CONTRACT. An engine that can answer in one call implements this and
 * nothing else, in one file: a name, what it can do, and how it translates.
 *
 * `translate` returns one result per request, keyed by
 * {@link TranslationRef} — same count, any order, and a request it cannot
 * answer comes back as a {@link TranslationRejection} rather than being
 * dropped. A dropped result is indistinguishable from a lost one, and the
 * worker would leave that cell owed forever.
 *
 * Throwing is allowed and means "the whole call failed": every cell in it stays
 * owed and is tried again on a later run. Returning a partial array is not.
 */
export interface TranslationProvider {
  /** Which engine this is; recorded on the queue document and on the history entry. */
  readonly name: MtProvider;
  /**
   * Absent when this engine can be used. Present when it cannot — today, when
   * its credential has no value in this deployment.
   *
   * OPTIONAL ON PURPOSE. "A REST engine is `name` and `translate` and nothing
   * else" stays true: a provider that is always usable writes nothing here, and
   * only a factory that had to hand back an engine it could not build fills it
   * in. A caller checks `provider.unavailable !== undefined` before asking for
   * anything; {@link unavailableProvider} is what such a factory returns.
   */
  readonly unavailable?: ProviderUnavailable;
  /**
   * Whether this engine can serve one shape of request — REQUIRED, unlike
   * {@link TranslationProvider.unavailable}.
   *
   * NOT OPTIONAL, and the asymmetry is deliberate. An absent `unavailable` means
   * "usable", which is the safe reading: a provider that forgot to mention a
   * missing credential fails its calls and the worker retries them. An absent
   * `capabilities` would have to mean "can do everything", and that reading is
   * not safe in the same way — it routes Arabic plurals into an engine that
   * cannot write them and spends the cell's retry budget discovering it. So a new
   * engine that does not answer this question is a COMPILE ERROR rather than a
   * silent yes, which is the only version of this that a rushed afternoon cannot
   * get wrong.
   *
   * It may be asked on every group of every run, so an implementation that reads
   * a list-languages endpoint must CACHE it (see
   * `functions/src/mt/providers/catalog.ts`); a scheduled worker must not call an
   * engine's catalogue once per cell. It is async for exactly that reason and for
   * no other — an engine that decides from arithmetic alone still returns a
   * resolved promise.
   */
  capabilities(query: MtCapabilityQuery): Promise<MtCapability>;
  translate(requests: readonly TranslationRequest[]): Promise<TranslationResult[]>;
}

/**
 * The stand-in for an engine that cannot be built, so a factory never throws and
 * never returns `undefined`.
 *
 * WHY A STAND-IN RATHER THAN `undefined`. Every caller already has a
 * `TranslationProvider`; a nullable one would put a branch at each of the four
 * places the worker builds an engine, and the day a chain iterates providers it
 * would put one there too. This keeps the type total and moves the question to a
 * field anyone can read.
 *
 * `translate` REJECTS rather than returning failures. Reaching it means a caller
 * skipped the check, which is a bug in the caller and not a translation that
 * went wrong; rejecting says so loudly and, per the contract above, leaves every
 * cell in the call still owed. It has no batch lifecycle, so
 * {@link supportsBatchLifecycle} is false for it as well.
 */
export function unavailableProvider(
  name: MtProvider,
  missingCredential: string,
  /**
   * A better sentence, when "the secret has no value" is not the true story —
   * Google authenticates with ADC and has no secret at all, so what it can be
   * missing is an ambient project id rather than something anyone sets in Secret
   * Manager. The default is right for every engine that does have a key.
   */
  customReason?: string,
): TranslationProvider {
  const reason =
    customReason ??
    `${name} is not configured: the ${missingCredential} secret has no value in this deployment`;
  return {
    name,
    unavailable: { missingCredential, reason },
    // Answers rather than rejects, and answers NO. `providerCapability` never
    // reaches it — it reads `unavailable` first — but a caller that asked anyway
    // must get the same verdict from either field rather than an exception from
    // one and a skip from the other.
    capabilities: () => Promise.resolve(cannotTranslate(reason)),
    translate: () => Promise.reject(new Error(reason)),
  };
}

/**
 * The SAME contract, for an engine that cannot answer in one call.
 *
 * WHY IT EXISTS. Claude's bulk path is the Message Batches API, which is
 * submit-now / collect-later: a job is documented to finish within an hour
 * typically and 24 hours at worst. A `translate()` that awaited it would either
 * block a scheduled function for hours or abandon batching and its 50% price,
 * and batching is a requirement rather than an optimisation. So a job-based
 * engine expresses the same contract in three steps, and the worker prefers
 * these when they are offered.
 *
 * The job id is OPAQUE — the worker stores it on the queue documents and hands
 * it back, and only the provider knows what it means. `collect` is told which
 * translations the caller is still waiting on, because an engine that keys its
 * results by an id of its own (Claude hashes the queue document id into a
 * `custom_id`) needs the originals to map back, and the mapping must never be
 * rebuilt by position.
 */
export interface TranslationBatchProvider extends TranslationProvider {
  /** Hand over a job and return its id. Throwing means nothing was submitted. */
  submit(requests: readonly TranslationRequest[]): Promise<string>;
  /** True once the job's results can be read. */
  hasFinished(jobId: string): Promise<boolean>;
  /** The results of a finished job, in whatever order the engine produced them. */
  collect(
    jobId: string,
    expected: readonly TranslationRef[],
  ): Promise<AsyncIterable<TranslationResult>>;
}

/**
 * Whether this provider is job-based.
 *
 * Structural, not a flag: a provider cannot claim a lifecycle it did not
 * implement, and adding a REST provider means writing `capabilities` and
 * `translate` and nothing else — no registration, no lifecycle declaration.
 */
export function supportsBatchLifecycle(
  provider: TranslationProvider,
): provider is TranslationBatchProvider {
  const candidate = provider as Partial<TranslationBatchProvider>;
  return (
    typeof candidate.submit === 'function' &&
    typeof candidate.hasFinished === 'function' &&
    typeof candidate.collect === 'function'
  );
}
