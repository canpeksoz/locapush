/**
 * `checkBundleServing`, against a fetcher that answers exactly what GCS answers.
 *
 * WHY A FAKE AND NOT THE LIVE BUCKET. Nothing has ever been published to the production bundles
 * bucket, so the SUCCESS path of this check cannot be exercised against it — a live-only probe
 * would ship with its happy path unproven, which is the half that decides whether a green button
 * means anything. The fake also lets the four failure modes be reproduced exactly, including two
 * that would require breaking production to see.
 *
 * THE BODIES ARE GCS'S OWN. The XML error shapes below were captured from real responses on
 * 2026-09-14, not written from memory: that is what the code matches on, so a paraphrase would test
 * the paraphrase.
 */

import { describe, expect, it } from 'vitest';
import { checkBundleServing, type PublicFetch } from '../src/serving-check';

const BASE = 'https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles';
const PROJECT = 'prj_8f2k1';

const encoder = new TextEncoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);

const NO_SUCH_BUCKET = bytes(
  "<?xml version='1.0' encoding='UTF-8'?><Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist.</Message></Error>",
);
const NO_SUCH_KEY = bytes(
  "<?xml version='1.0' encoding='UTF-8'?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>",
);

const LOCALE_BODY = '{"locale":"en","dir":"ltr","strings":{"app.home.title":"Today","a.b":"c"}}';

function manifestBody(hash: string): string {
  return JSON.stringify({
    version: 12,
    publishedAt: '2026-09-14T10:00:00Z',
    sourceLocale: 'en',
    locales: {
      en: { path: '12/en.json', hash, bytes: LOCALE_BODY.length, dir: 'ltr' },
      tr: { path: '12/tr.json', hash: 'aaaaaaaa', bytes: 400, dir: 'ltr' },
    },
  });
}

/** A hasher that is deterministic and NOT sha256 — the real one is tested in the Dart package. */
const hash = (input: Uint8Array): string =>
  (input.length % 2 === 0 ? 'cafe' : 'beef') + String(input.length % 10000).padStart(4, '0');

/** Routes exact URLs; anything unrouted is a 404 NoSuchKey, which is what an empty bucket does. */
function fetcher(routes: Record<string, { status: number; bytes: Uint8Array }>): PublicFetch {
  return (url) => Promise.resolve(routes[url] ?? { status: 404, bytes: NO_SUCH_KEY });
}

const CONTROL_URL = `${BASE}-does-not-exist-9x/bundles/${PROJECT}/manifest.json`;
const MANIFEST_URL = `${BASE}/bundles/${PROJECT}/manifest.json`;
const FILE_URL = `${BASE}/bundles/${PROJECT}/12/en.json`;

/** Every case shares a working control, except the one that is about the control. */
const CONTROL_OK = { [CONTROL_URL]: { status: 404, bytes: NO_SUCH_BUCKET } };

describe('checkBundleServing', () => {
  it('reports a serving bundle, with the numbers a reader wants', async () => {
    const good = hash(bytes(LOCALE_BODY));
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({
        ...CONTROL_OK,
        [MANIFEST_URL]: { status: 200, bytes: bytes(manifestBody(good)) },
        [FILE_URL]: { status: 200, bytes: bytes(LOCALE_BODY) },
      }),
    });

    expect(report.state).toBe('published');
    expect(report.controlOk).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.version).toBe(12);
    expect(report.localeCount).toBe(2);
    // The sum of the manifest's own `bytes`, which is what a cold install downloads.
    expect(report.totalBytes).toBe(LOCALE_BODY.length + 400);
    expect(report.publishedAt).toBe('2026-09-14T10:00:00Z');
    // End to end: manifest -> the entry's path -> the bytes -> the hash -> the strings.
    expect(report.verified).toEqual({
      path: '12/en.json',
      hash: good,
      stringCount: 2,
      wireBytes: LOCALE_BODY.length,
    });
  });

  it('calls nothing published a normal state, not a fault', async () => {
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      // Nothing routed: the bucket answers NoSuchKey, exactly as an empty public bucket does.
      fetchPublic: fetcher(CONTROL_OK),
    });

    expect(report.state).toBe('not-published');
    expect(report.problems).toEqual([]);
  });

  it('tells a wrong bucket from an empty one', async () => {
    // THE DISTINCTION THE WHOLE CHECK RESTS ON. Both are HTTP 404; only the code differs.
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({
        ...CONTROL_OK,
        [MANIFEST_URL]: { status: 404, bytes: NO_SUCH_BUCKET },
      }),
    });

    expect(report.state).toBe('problem');
    expect(report.problems).toEqual([{ kind: 'no-such-bucket', url: MANIFEST_URL }]);
  });

  it('reports a missing public IAM binding as itself', async () => {
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({ ...CONTROL_OK, [MANIFEST_URL]: { status: 403, bytes: bytes('') } }),
    });

    expect(report.problems).toEqual([{ kind: 'forbidden', url: MANIFEST_URL, status: 403 }]);
  });

  it('says the control is broken rather than reporting through a broken control', async () => {
    // A bucket that cannot exist answering 200 means the discriminator does not discriminate, and
    // every verdict below it is unreadable. It is a field of its own for that reason.
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({ [CONTROL_URL]: { status: 200, bytes: bytes('{}') } }),
    });

    expect(report.controlOk).toBe(false);
  });

  it('refuses a locale file whose bytes do not match the manifest hash', async () => {
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({
        ...CONTROL_OK,
        [MANIFEST_URL]: { status: 200, bytes: bytes(manifestBody('deadbeef')) },
        [FILE_URL]: { status: 200, bytes: bytes(LOCALE_BODY) },
      }),
    });

    expect(report.state).toBe('problem');
    expect(report.problems[0]).toMatchObject({ kind: 'hash-mismatch', path: '12/en.json' });
    // The manifest numbers are still reported: the publish happened, one file is wrong.
    expect(report.version).toBe(12);
  });

  it('reports a manifest that names a file nobody serves', async () => {
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({
        ...CONTROL_OK,
        [MANIFEST_URL]: { status: 200, bytes: bytes(manifestBody(hash(bytes(LOCALE_BODY)))) },
        // FILE_URL unrouted -> 404.
      }),
    });

    expect(report.problems).toEqual([
      { kind: 'missing-locale-file', path: '12/en.json', status: 404 },
    ]);
  });

  it('refuses something that parses but is not a manifest', async () => {
    const report = await checkBundleServing({
      baseUrl: BASE,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({
        ...CONTROL_OK,
        [MANIFEST_URL]: { status: 200, bytes: bytes('{"hello":"world"}') },
      }),
    });

    expect(report.problems[0]).toMatchObject({ kind: 'bad-manifest' });
  });

  it('trims trailing slashes off the base URL rather than asking for a doubled path', async () => {
    // `{base}//bundles/…` is a different object to GCS, and the mistake is invisible in a config
    // file. The Dart SDK trims too (`wire_test.dart`); this keeps the two agreeing.
    const report = await checkBundleServing({
      baseUrl: `${BASE}///`,
      projectId: PROJECT,
      hash,
      fetchPublic: fetcher({ ...CONTROL_OK }),
    });

    expect(report.manifestUrl).toBe(MANIFEST_URL);
  });
});
