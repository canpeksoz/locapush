/**
 * The parts of `store.ts` that do not need a bucket.
 *
 * Almost all of that module is round trips against Cloud Storage and is proved
 * in `rules-tests/publish.test.ts` against the emulator -- and, for
 * `ifGenerationMatch`, deliberately not proved anywhere, because the emulator
 * ignores it (see that module's header). What IS pure is which bucket a publish
 * writes to, and it is worth a unit test precisely because nothing else can
 * catch it: an unset variable resolving to the wrong bucket does not throw, it
 * publishes to the wrong place and is discovered by an app that 404s.
 */

import { describe, expect, it } from 'vitest';
import { bundleBucketName } from '../../src/publish/store';
import { PublishError } from '../../src/publish/errors';

describe('which bucket a publish writes to', () => {
  it('uses the configured bucket when one is set', () => {
    expect(bundleBucketName('__FIREBASE_PROJECT_ID__-bundles')).toBe(
      '__FIREBASE_PROJECT_ID__-bundles',
    );
  });

  it('REFUSES the empty string, which is what an unset param actually reads as', () => {
    // The specific case worth its own test, because it is the one a reasonable
    // guard misses. `defineString`'s `default` is a PROMPTING default;
    // `StringParam.runtimeValue()` is `process.env[name] || ''` in
    // firebase-functions 7.3.2, so an unset parameter arrives as `''` and NEVER
    // as `undefined`. A guard written against `undefined` alone would let every
    // blank straight through to `bucket('')`.
    expect(() => bundleBucketName('')).toThrow(PublishError);
    // The message has to name the parameter: the person reading it is looking at
    // a failed deploy and needs to know what to set, not that something is wrong.
    expect(() => bundleBucketName('')).toThrow(/BUNDLES_BUCKET/);
  });

  it('refuses an absent value too', () => {
    expect(() => bundleBucketName(undefined)).toThrow(PublishError);
  });

  it('treats whitespace as blank rather than as a bucket name', () => {
    // The shape of a `.env` typo. `bucket(' ')` would 404 on every publish, which
    // reads as a missing bundle rather than as a misconfiguration.
    expect(() => bundleBucketName('   ')).toThrow(/BUNDLES_BUCKET/);
    expect(() => bundleBucketName('\n')).toThrow(/BUNDLES_BUCKET/);
  });

  it('trims a configured name, because a trailing space in a .env line is invisible', () => {
    expect(bundleBucketName('  __FIREBASE_PROJECT_ID__-bundles \n')).toBe(
      '__FIREBASE_PROJECT_ID__-bundles',
    );
  });

  it('refuses rather than falling back, and the failure names the consequence', () => {
    // WHY REFUSING IS THE POINT, and not merely tidier. Falling back to
    // `getStorage().bucket()` would publish into the DEFAULT bucket, which is
    // deliberately private (DEPLOY.md, step 4). The publish would report success,
    // the panel would show a green release, the logs would show nothing wrong --
    // and every shipped app would 403 on every bundle. A deploy that refuses is a
    // ten-second fix; one that succeeds into the wrong bucket is a support ticket
    // about an app that stopped updating.
    try {
      bundleBucketName('');
      expect.unreachable('a blank bucket must not resolve');
    } catch (error) {
      expect(error).toBeInstanceOf(PublishError);
      expect((error as PublishError).code).toBe('failed-precondition');
      expect((error as Error).message).toMatch(/403|default bucket|DEPLOY\.md/);
    }
  });
});
