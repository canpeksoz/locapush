/**
 * What an engine says it can translate, read from the engine and remembered.
 *
 * WHY THIS EXISTS AT ALL. The product owner's rule is that a provider declares
 * its locales "at runtime rather than from a hardcoded table, read from that
 * provider's own list-languages endpoint". A table in the tree would be a
 * snapshot of a vendor's support matrix that nothing updates, and the first
 * locale it got wrong would show up as a cell that fails validation rather than
 * as an engine that was skipped.
 *
 * WHY IT IS CACHED, AND WHERE. `capabilities()` is asked once per (engine, target
 * locale, key type) per project per run, and the worker runs every five minutes
 * over every project. Uncached, a 55-locale project would fetch Google's
 * catalogue 55 times in one run and 15,840 times a day for an answer that changes
 * a few times a year. The cache is therefore PROCESS-WIDE rather than per
 * provider instance -- `translationProviderFor` builds a fresh provider per
 * project per run, so anything held on the instance would be thrown away before
 * it was used twice.
 *
 * WHAT A COLD, UNREACHABLE START DOES. Nothing here retries, and nothing here
 * substitutes a guess. A failed load is remembered for {@link FAILURE_TTL_MS}
 * only, which is shorter than the worker's own five-minute cadence, so the next
 * run asks again; within the run every caller shares the one failure instead of
 * hammering an endpoint that is down. The provider turns that failure into
 * `{ can: false }` and the chain moves to the next engine -- see
 * `packages/shared/src/mt-provider.ts`. A catalogue that cannot be read is an
 * engine that is skipped, never an engine that is assumed to support everything.
 */

/**
 * The language codes one engine accepts, IN THAT ENGINE'S OWN SPELLING.
 *
 * Not normalised on the way in, deliberately: the code that comes back from the
 * catalogue is the code that must be sent on the translate call, and the two
 * vendors do not agree on casing (DeepL v2 answered `EN-GB`, v3 answers `en-GB`;
 * Google answers `zh-CN`). {@link matchLocale} does the comparing and hands back
 * the ORIGINAL string, so a provider never builds a code of its own.
 */
export interface LanguageCatalog {
  /** Codes this engine can translate FROM. */
  readonly source: readonly string[];
  /** Codes this engine can translate INTO. Often a different set: DeepL's variants are target-only. */
  readonly target: readonly string[];
}

/** A catalogue read, already cached. */
export type CatalogLoader = () => Promise<LanguageCatalog>;

/**
 * How long a successful catalogue is trusted.
 *
 * Twelve hours because a vendor's language list changes a few times a year and
 * because a Cloud Functions instance rarely lives that long anyway -- the TTL is
 * the bound on staleness for an instance that DOES, not the mechanism that keeps
 * this fresh. A new locale therefore appears within half a day at worst, and
 * usually at the next cold start.
 */
const SUCCESS_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * How long a FAILED catalogue read is remembered.
 *
 * Sixty seconds: shorter than the worker's five-minute schedule, so a failure
 * never survives into the next run and an endpoint that comes back is used
 * immediately; long enough that one run's many groups share a single failed call
 * instead of re-dialling a dead endpoint per locale.
 *
 * A failure is remembered AT ALL -- rather than cleared instantly -- for that
 * second reason only. It is never remembered as an answer: callers see the
 * rejection, not an empty catalogue, because an empty catalogue would read as
 * "this engine supports no locales", which is a measurement nobody took.
 */
const FAILURE_TTL_MS = 60 * 1000;

interface CacheEntry {
  expiresAt: number;
  readonly catalog: Promise<LanguageCatalog>;
}

/** Options only a test sets; production takes every default. */
export interface CatalogCacheOptions {
  ttlMs?: number;
  failureTtlMs?: number;
  /** Injected so a test can move time without sleeping. */
  now?: () => number;
}

/**
 * Wrap a catalogue read in a TTL cache.
 *
 * THE PROMISE IS CACHED, NOT THE VALUE, which is what makes two callers in the
 * same tick share one HTTPS call rather than race to make two. The expiry is set
 * to the FAILURE ttl the moment the call starts and only extended once it
 * resolves, so a call that is still in flight, and a call that rejected, are both
 * covered by the short window without anything having to inspect the outcome
 * twice.
 */
export function cachedLanguageCatalog(
  load: CatalogLoader,
  options: CatalogCacheOptions = {},
): CatalogLoader {
  const ttlMs = options.ttlMs ?? SUCCESS_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? FAILURE_TTL_MS;
  const now = options.now ?? Date.now;
  let entry: CacheEntry | undefined;

  return () => {
    const current = entry;
    if (current !== undefined && now() < current.expiresAt) return current.catalog;

    const startedAt = now();
    const catalog = load();
    const fresh: CacheEntry = { expiresAt: startedAt + failureTtlMs, catalog };
    entry = fresh;
    void catalog.then(
      () => {
        // Only if this is still the current entry: a later load that already
        // replaced it must not have its expiry overwritten by an older one.
        if (entry === fresh) fresh.expiresAt = startedAt + ttlMs;
      },
      () => {
        // Deliberately empty, and deliberately present. The caller gets the
        // rejection; this handler exists so a cached rejected promise that nobody
        // has awaited yet cannot raise `unhandledRejection` and take down the
        // function instance.
      },
    );
    return catalog;
  };
}

/**
 * The process-wide catalogue cache, one loader per key.
 *
 * KEYED, because "the engine's catalogue" is not one thing: Google's answer
 * belongs to a GCP project and DeepL's to an account, and a key that folded two
 * of those together would serve one deployment's language list to another. The
 * key is the caller's to choose and should name everything the answer depends on.
 *
 * Module-level state, which this codebase otherwise avoids, for the reason at the
 * top of this file: the thing that must outlive a provider instance cannot live
 * on one. Providers take their loader as an option, so no test touches this map --
 * it is reached only through the real client wiring in `./index.ts`.
 */
const SHARED = new Map<string, CatalogLoader>();

/** The cached loader for `key`, created from `load` the first time the key is seen. */
export function sharedLanguageCatalog(key: string, load: CatalogLoader): CatalogLoader {
  const existing = SHARED.get(key);
  if (existing !== undefined) return existing;
  const loader = cachedLanguageCatalog(load);
  SHARED.set(key, loader);
  return loader;
}

/** Lowercase, and `pt_BR` written the way every one of these APIs writes it. */
function normalise(code: string): string {
  return code.trim().toLowerCase().replace(/_/g, '-');
}

/**
 * The engine's own code for one of our locales, or `undefined` when it has none.
 *
 * ONE FUNCTION FOR BOTH THE CAPABILITY ANSWER AND THE CODE THAT IS SENT. If
 * `capabilities()` decided support one way and `translate()` built a code another
 * way, the two could disagree -- the engine would be declared able and then asked
 * in a dialect it does not speak, which comes back as a 400 per cell. Returning
 * the matched string makes that impossible by construction.
 *
 * NARROWING ONLY, and this is the interesting rule. `de-AT` matches an engine
 * that offers `de`, because a regional variant asked of an engine that has only
 * the base language is the translation anyone would expect. `pt` does NOT match
 * an engine that offers only `pt-BR` and `pt-PT`: picking one of those is a
 * product decision about which Portuguese a project ships, and an engine picking
 * it silently would write a translation nobody chose. An unmatched locale is a
 * skip, and the next engine in the chain -- Claude, which needs no catalogue --
 * answers it.
 */
export function matchLocale(codes: readonly string[], locale: string): string | undefined {
  const wanted = normalise(locale);
  const exact = findCode(codes, wanted);
  if (exact !== undefined) return exact;

  const base = wanted.split('-')[0];
  if (base === undefined || base === wanted) return undefined;
  return findCode(codes, base);
}

/**
 * Codes that name THE SAME written language under two spellings, so matching one to the other is
 * not a product decision (unlike `pt` → `pt-BR`). Found 2026-11-17: Cobalt's `nb` had 0 of 544
 * keys translated because Google lists Norwegian as `no` (its Norwegian IS Bokmål), and every
 * Bokmål cell went `unroutable`. `iw`, `tl` and `jw` are the legacy ISO codes some vendors still
 * answer for Hebrew, Filipino and Javanese.
 */
const SAME_LANGUAGE: Readonly<Record<string, readonly string[]>> = {
  nb: ['no'],
  no: ['nb'],
  he: ['iw'],
  iw: ['he'],
  fil: ['tl'],
  tl: ['fil'],
  jv: ['jw'],
  jw: ['jv'],
};

function findCode(codes: readonly string[], wanted: string): string | undefined {
  const exact = codes.find((code) => normalise(code) === wanted);
  if (exact !== undefined) return exact;
  for (const alias of SAME_LANGUAGE[wanted] ?? []) {
    const found = codes.find((code) => normalise(code) === alias);
    if (found !== undefined) return found;
  }
  return undefined;
}
