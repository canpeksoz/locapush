/**
 * Is a project's published bundle actually being served to an anonymous client?
 *
 * ONE IMPLEMENTATION, THREE CALLERS: `test/serving-live.test.ts` runs it against the real bucket
 * from a terminal (`pnpm check:bundles`), `functions/src/serving/callables.ts` runs it behind the
 * panel's button, and `test/serving-check.test.ts` runs it against a fake fetcher.
 *
 * The third is not a convenience — it is the only place the SUCCESS path is exercised at all,
 * because nothing has ever been published to the production bucket. A check that existed only as a
 * live probe would ship with its happy path unproven, which is the half that decides whether a
 * green button means anything.
 *
 * WHAT IT PROVES: our serving side. What it CANNOT prove: that any app is wired up correctly. An
 * app does not report to us and must not start to, so the app-side half is a diagnostic the
 * developer prints on the device. Every caller is required to say so out loud.
 *
 * THE FAILURE MODES ARE TOLD APART BY GCS'S OWN ERROR CODE, measured on 2026-09-14 against the real
 * buckets rather than read out of documentation:
 *
 *   | answer                | meaning                                                |
 *   | --------------------- | ------------------------------------------------------ |
 *   | 200                   | serving                                                |
 *   | 404 `NoSuchKey`       | right bucket, nothing published for THIS project      |
 *   | 404 `NoSuchBucket`    | wrong bucket name, or one an anonymous client may not see |
 *   | 401 / 403             | the bucket is there and the public IAM binding is not  |
 *
 * `NoSuchKey` is therefore not merely "empty": it is positive evidence that the address is right
 * and readable, because a bucket nobody may read answers `NoSuchBucket` instead.
 */

import { BUNDLE_HASH_LENGTH, type BundleManifest } from './bundle';

/** The bytes and status of one anonymous GET. Injected so tests need no network. */
export interface PublicFetch {
  (url: string): Promise<{ status: number; bytes: Uint8Array }>;
}

/** First {@link BUNDLE_HASH_LENGTH} hex characters of the SHA-256 of the RAW bytes. */
export interface BundleHasher {
  (bytes: Uint8Array): Promise<string> | string;
}

export interface ServingCheckInput {
  /** The bucket ROOT, e.g. `https://storage.googleapis.com/<bucket>`. */
  baseUrl: string;
  projectId: string;
  fetchPublic: PublicFetch;
  hash: BundleHasher;
}

export type ServingProblem =
  | { kind: 'no-such-bucket'; url: string }
  | { kind: 'forbidden'; url: string; status: number }
  | { kind: 'unexpected-status'; url: string; status: number; code?: string }
  | { kind: 'bad-manifest'; detail: string }
  | { kind: 'missing-locale-file'; path: string; status: number }
  | { kind: 'hash-mismatch'; path: string; expected: string; actual: string }
  | { kind: 'unreadable-locale-file'; path: string; detail: string };

export interface ServingReport {
  /** The URL that was asked, so a report can be read without re-deriving it. */
  manifestUrl: string;
  /**
   * The negative control: a bucket that cannot exist must answer `NoSuchBucket`.
   *
   * When it does not, nothing below can be read — the check cannot tell a wrong bucket from an
   * unpublished project — so this is reported as its own field rather than folded into the result.
   */
  controlOk: boolean;
  /** `published` is the only state in which the manifest fields below are set. */
  state: 'published' | 'not-published' | 'problem';
  problems: ServingProblem[];
  version?: number;
  /**
   * How many locales the manifest NAMES, which is how many the bundle can serve.
   *
   * Not the project's target count, and the gap is deliberate: since 2026-09-15 a target nothing is
   * translated into is left out of the bundle entirely (`bundle-build.ts`, rule 3). A project with
   * 52 targets and 14 of them untranslated reports 39 here — 38 targets plus the source locale —
   * and that is the number that describes what a device can actually resolve.
   */
  localeCount?: number;
  /** Sum of the manifest's own `bytes` fields; what a cold install would download. */
  totalBytes?: number;
  publishedAt?: string;
  sourceLocale?: string;
  /** The one locale file that was fetched and hash-verified end to end. */
  verified?: { path: string; hash: string; stringCount: number; wireBytes: number };
}

const decoder = new TextDecoder();

/** GCS puts a machine-readable code in its XML error bodies; that is what is matched, not prose. */
function errorCode(bytes: Uint8Array): string | undefined {
  return /<Code>([^<]+)<\/Code>/.exec(decoder.decode(bytes))?.[1];
}

export async function checkBundleServing(input: ServingCheckInput): Promise<ServingReport> {
  const root = `${input.baseUrl.replace(/\/+$/, '')}/bundles/${input.projectId}`;
  const manifestUrl = `${root}/manifest.json`;
  const problems: ServingProblem[] = [];

  // The control first, because everything else is read through it.
  const controlUrl = `${input.baseUrl.replace(/\/+$/, '')}-does-not-exist-9x/bundles/${input.projectId}/manifest.json`;
  const control = await input.fetchPublic(controlUrl);
  const controlOk = control.status === 404 && errorCode(control.bytes) === 'NoSuchBucket';

  const manifest = await input.fetchPublic(manifestUrl);
  const code = errorCode(manifest.bytes);

  if (manifest.status === 404 && code === 'NoSuchBucket') {
    return {
      manifestUrl,
      controlOk,
      state: 'problem',
      problems: [{ kind: 'no-such-bucket', url: manifestUrl }],
    };
  }
  if (manifest.status === 401 || manifest.status === 403) {
    return {
      manifestUrl,
      controlOk,
      state: 'problem',
      problems: [{ kind: 'forbidden', url: manifestUrl, status: manifest.status }],
    };
  }
  if (manifest.status === 404 && code === 'NoSuchKey') {
    return { manifestUrl, controlOk, state: 'not-published', problems: [] };
  }
  if (manifest.status !== 200) {
    return {
      manifestUrl,
      controlOk,
      state: 'problem',
      problems: [
        {
          kind: 'unexpected-status',
          url: manifestUrl,
          status: manifest.status,
          ...(code === undefined ? {} : { code }),
        },
      ],
    };
  }

  let parsed: BundleManifest;
  try {
    parsed = JSON.parse(decoder.decode(manifest.bytes)) as BundleManifest;
  } catch (error) {
    return {
      manifestUrl,
      controlOk,
      state: 'problem',
      problems: [{ kind: 'bad-manifest', detail: `not JSON: ${String(error)}` }],
    };
  }

  const entries = Object.entries(parsed.locales ?? {});
  if (typeof parsed.version !== 'number' || entries.length === 0) {
    return {
      manifestUrl,
      controlOk,
      state: 'problem',
      problems: [
        {
          kind: 'bad-manifest',
          detail: `parsed, but is not a manifest: version=${JSON.stringify(parsed.version)}, ${String(entries.length)} locales`,
        },
      ],
    };
  }

  const report: ServingReport = {
    manifestUrl,
    controlOk,
    state: 'published',
    problems,
    version: parsed.version,
    localeCount: entries.length,
    totalBytes: entries.reduce((sum, [, entry]) => sum + (Number(entry.bytes) || 0), 0),
    publishedAt: parsed.publishedAt,
    sourceLocale: parsed.sourceLocale,
  };

  /*
   * ONE locale file, and it is the SOURCE locale rather than the first or a random one: every
   * fallback chain ends there, so it is the file whose absence breaks every locale at once. Fetching
   * all of them would turn a check into a download.
   */
  const entry = parsed.locales[parsed.sourceLocale];
  if (entry === undefined) {
    problems.push({
      kind: 'bad-manifest',
      detail: `names sourceLocale ${JSON.stringify(parsed.sourceLocale)} but carries no entry for it`,
    });
    report.state = 'problem';
    return report;
  }

  const file = await input.fetchPublic(`${root}/${entry.path}`);
  if (file.status !== 200) {
    problems.push({ kind: 'missing-locale-file', path: entry.path, status: file.status });
    report.state = 'problem';
    return report;
  }

  const actual = (await input.hash(file.bytes)).toLowerCase();
  if (actual !== String(entry.hash).toLowerCase() || actual.length !== BUNDLE_HASH_LENGTH) {
    problems.push({
      kind: 'hash-mismatch',
      path: entry.path,
      expected: String(entry.hash),
      actual,
    });
    report.state = 'problem';
    return report;
  }

  let stringCount: number;
  try {
    const body = JSON.parse(decoder.decode(file.bytes)) as { strings?: Record<string, string> };
    if (typeof body.strings !== 'object' || body.strings === null)
      throw new Error('no `strings` object');
    stringCount = Object.keys(body.strings).length;
  } catch (error) {
    problems.push({ kind: 'unreadable-locale-file', path: entry.path, detail: String(error) });
    report.state = 'problem';
    return report;
  }

  report.verified = { path: entry.path, hash: actual, stringCount, wireBytes: file.bytes.length };
  return report;
}
