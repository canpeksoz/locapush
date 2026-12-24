/**
 * The same check, against the REAL bucket, with no credentials of any kind.
 *
 * WHY IT IS A TEST AND NOT A SCRIPT. It was a script first. A `.mjs` in `scripts/` cannot import
 * TypeScript — `node --experimental-strip-types` does not resolve this package's extensionless
 * imports, `vite-node` is not installed and `esbuild` is not resolvable from the repo root — so the
 * script would have had to RE-IMPLEMENT the one thing worth testing: the mapping from a GCS error
 * code to a meaning. Two implementations of a discriminator is exactly the drift this whole round
 * is about, so the probe moved to where the implementation already is.
 *
 *     TMS_PROJECT_ID=<id> pnpm check:bundles
 *
 * IT SKIPS LOUDLY AND NEVER SILENTLY. Without a project id there is nothing to ask about — this
 * check is about ONE project's bundle, and guessing which would make a green result meaningless.
 * The skip is announced on stderr, in the shape `probe.ts` uses for the emulator suite, because a
 * suite that quietly does nothing is worse than no suite.
 *
 * IT IS NOT AN ASSERTION THAT SOMETHING IS PUBLISHED. `not-published` is a legitimate state and
 * passes: the bucket answering `NoSuchKey` rather than `NoSuchBucket` is itself the proof that the
 * address is right and world-readable. What fails is a wrong bucket, a missing IAM binding, a
 * manifest that is not one, a file the manifest names but nobody serves, and a hash mismatch.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { BUNDLE_HASH_LENGTH } from '../src/bundle';
import { PRODUCTION_PROJECT_ID } from '../src/deployment';
import { checkBundleServing, type ServingReport } from '../src/serving-check';

const ENV_PATH = fileURLToPath(
  new URL(`../../../functions/.env.${PRODUCTION_PROJECT_ID}`, import.meta.url),
);

/**
 * The bucket the PUBLISHER writes to, read from the file its Functions param resolves from.
 *
 * Not `DEFAULT_BUNDLE_BASE_URL`: that constant is held to this same file by
 * `bundles-bucket.test.ts`, and a live probe that read the constant would be asking the deployment
 * a question it had already answered from the tree.
 */
function bundlesBucket(): string {
  const found = [
    ...readFileSync(ENV_PATH, 'utf8').matchAll(/^[ \t]*BUNDLES_BUCKET[ \t]*=[ \t]*(.*)$/gm),
  ].map((match) => (match[1] ?? '').trim().replace(/^["']|["']$/g, ''));
  if (found.length !== 1 || found[0] === undefined || found[0] === '') {
    throw new Error(
      `expected exactly one BUNDLES_BUCKET in ${ENV_PATH}, found ${String(found.length)}`,
    );
  }
  return found[0];
}

const projectId = process.env.TMS_PROJECT_ID ?? '';

if (projectId === '') {
  process.stderr.write(
    '\n!!! BUNDLE SERVING NOT PROBED, NOTHING WAS VERIFIED: set TMS_PROJECT_ID to the project ' +
      'whose published bundle should be checked, e.g. `TMS_PROJECT_ID=prj_8f2k1 pnpm check:bundles`.\n\n',
  );
}

describe.skipIf(projectId === '')('the published bundle, as a shipped app sees it', () => {
  let report: ServingReport;

  beforeAll(async () => {
    report = await checkBundleServing({
      baseUrl: `https://storage.googleapis.com/${bundlesBucket()}`,
      projectId,
      // A real anonymous GET. No Firebase package is imported in this file at all: if it needed
      // one, the instrument would have stopped measuring its subject.
      fetchPublic: async (url) => {
        const response = await fetch(url, { redirect: 'follow' });
        return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
      },
      hash: (bytes) =>
        createHash('sha256').update(bytes).digest('hex').slice(0, BUNDLE_HASH_LENGTH),
    });
    process.stdout.write(`\n${describeReport(report)}\n`);
  }, 30_000);

  it('has a working discriminator, or nothing below it can be read', () => {
    // The negative control, asserted first and separately: a bucket that cannot exist must answer
    // NoSuchBucket. Without that, a wrong bucket and an unpublished project are the same 404.
    expect(report.controlOk).toBe(true);
  });

  it('is served from a bucket an anonymous client can read', () => {
    expect(report.problems, describeReport(report)).toEqual([]);
    expect(report.state).not.toBe('problem');
  });

  it('serves a manifest whose source-locale file exists and hash-verifies, once published', () => {
    if (report.state === 'not-published') {
      // Not a failure, and not silently skipped either — the line above already printed it.
      expect(report.problems).toEqual([]);
      return;
    }
    expect(
      report.verified,
      'a published manifest whose source locale was not verified',
    ).toBeDefined();
    expect(report.verified?.hash).toHaveLength(BUNDLE_HASH_LENGTH);
    expect(report.verified?.stringCount).toBeGreaterThan(0);
  });
});

/** What a human wants printed, including the sentence about what this cannot prove. */
function describeReport(report: ServingReport): string {
  const lines = [`  ..  ${report.manifestUrl}`];
  lines.push(
    `  ${report.controlOk ? 'ok' : '!!'}  negative control: a bucket that cannot exist answers NoSuchBucket`,
  );

  if (report.state === 'not-published') {
    lines.push(
      '  ok  nothing published for this project yet — and the bucket is reachable and public, ' +
        'because it answered NoSuchKey rather than NoSuchBucket',
    );
  } else if (report.state === 'published') {
    lines.push(
      `  ok  manifest v${String(report.version)} · ${String(report.localeCount)} locales · ` +
        `${(report.totalBytes ?? 0).toLocaleString('en-US')} bytes · published ${report.publishedAt ?? 'at an unrecorded time'}`,
    );
    if (report.verified !== undefined) {
      lines.push(
        `  ok  ${report.verified.path} fetched, parsed and hash-verified (${report.verified.hash}) · ` +
          `${String(report.verified.stringCount)} strings · ${String(report.verified.wireBytes)} bytes on the wire`,
      );
    }
  }
  for (const problem of report.problems) lines.push(`  !!  ${JSON.stringify(problem)}`);
  lines.push(
    '      This measures OUR serving side only. An app does not report to us, so whether one is',
    '      wired up correctly is answered on the device — see the diagnostic in Integration.',
  );
  return lines.join('\n');
}
