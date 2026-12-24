/**
 * `BUNDLES_BUCKET` in this package and `BUNDLES_BUCKET` in `functions/.env.__FIREBASE_PROJECT_ID__` are the
 * same fact stored twice, and nothing in either language can see the other.
 *
 * WHAT WENT WRONG, 2026-09-14. The panel's SDK snippet did not read either of them: it built the
 * bundle URL from the Firebase web config's `storageBucket`, which is the project's DEFAULT bucket
 * and deliberately private. It printed
 * `https://storage.googleapis.com/__FIREBASE_PROJECT_ID__.firebasestorage.app` for a week. Measured that day,
 * unauthenticated:
 *
 *     .../__FIREBASE_PROJECT_ID__-bundles/bundles/{id}/manifest.json              -> 404 NoSuchKey
 *     .../__FIREBASE_PROJECT_ID__.firebasestorage.app/bundles/{id}/manifest.json  -> 404 NoSuchBucket
 *
 * The panel now prints `DEFAULT_BUNDLE_BASE_URL`, so the value has ONE declaration in TypeScript.
 * This test is what keeps that declaration equal to the one the publisher actually writes to — a
 * Cloud Functions param, resolved from an env file at deploy time, which no TypeScript import can
 * reach.
 *
 * WHY THE ENV FILE IS THE AUTHORITY AND NOT THIS CONSTANT. `bundleBucketName`
 * (`functions/src/publish/store.ts`) reads `BUNDLES_BUCKET.value()` at runtime and throws on a
 * blank. A constant in the tree cannot make a deployed function write somewhere else; it can only
 * describe where it writes. So the direction of truth is env file -> constant, and the failure this
 * catches is somebody changing the bucket in one of them.
 *
 * THE LIVENESS CONTROLS ARE THE SAME THREE AS `allowed-domain.test.ts`, for the same reason: the
 * natural failure of a test shaped like this is an extractor that quietly finds nothing and then
 * compares nothing to nothing, passing forever while measuring nothing.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PRODUCTION_PROJECT_ID } from '../src/deployment';
import { BUNDLES_BUCKET, DEFAULT_BUNDLE_BASE_URL } from '../src/bundle';

/** Resolved from this file, not from `process.cwd()` — see `allowed-domain.test.ts`. */
const ENV_PATH = fileURLToPath(
  new URL(`../../../functions/.env.${PRODUCTION_PROJECT_ID}`, import.meta.url),
);

function readEnv(): string {
  return readFileSync(ENV_PATH, 'utf8');
}

/**
 * Every assignment to `BUNDLES_BUCKET` in a dotenv source, commented-out lines excluded.
 *
 * Enumerating the assignments rather than taking the first one is what lets the assertion below be
 * "there is exactly one, and it is ours". A second assignment further down the file would silently
 * win at deploy time, and it should stop this test rather than be averaged with the first.
 */
const ASSIGNMENT = /^[ \t]*BUNDLES_BUCKET[ \t]*=[ \t]*(.*)$/gm;

function bucketsIn(envSource: string): string[] {
  return [...envSource.matchAll(ASSIGNMENT)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1].trim().replace(/^["']|["']$/g, '')],
  );
}

describe('the extractor itself', () => {
  it('reads a functions env file that is really there', () => {
    // Control 1: the file was read, and it is the one that configures this project's functions.
    const source = readEnv();
    expect(source).toContain('BUNDLES_BUCKET');
    expect(source).toContain('Cloud Functions parameters');
    expect(source.length).toBeGreaterThan(200);
  });

  it('returns what the SOURCE says, not what the constant says', () => {
    // Control 2, and the important one. An extractor that always returned the shared constant
    // would make the equality test below unfalsifiable.
    const foreign = bucketsIn('# a comment\nBUNDLES_BUCKET=some-other-bucket\n');

    expect(foreign).toEqual(['some-other-bucket']);
    expect(foreign[0]).not.toBe(BUNDLES_BUCKET);
  });

  it('finds nothing in a source that sets nothing, so silence cannot pass for agreement', () => {
    expect(bucketsIn('OTHER_PARAM=x\n')).toEqual([]);
    // A commented-out assignment is not an assignment; dotenv would not apply it either.
    expect(bucketsIn('# BUNDLES_BUCKET=__FIREBASE_PROJECT_ID__-bundles\n')).toEqual([]);
    // A name that merely ENDS with ours is a different parameter.
    expect(bucketsIn('OLD_BUNDLES_BUCKET=legacy\n')).toEqual([]);
  });
});

describe('the panel prints the bucket the publisher writes to', () => {
  it('the env file sets exactly one bundles bucket, and it is the shared constant', () => {
    const found = bucketsIn(readEnv());

    // Control 3: the COUNT first. An extraction that found nothing fails here, loudly, instead of
    // sliding past an equality that was never evaluated.
    expect(found, `no BUNDLES_BUCKET extracted from ${ENV_PATH}`).toHaveLength(1);
    expect(found[0]).toBe(BUNDLES_BUCKET);
  });

  it('the base URL is the bucket root, and carries no object path', () => {
    expect(DEFAULT_BUNDLE_BASE_URL).toBe(`https://storage.googleapis.com/${BUNDLES_BUCKET}`);
    /*
     * The SDK appends `bundles/{projectId}/manifest.json` itself (`wire.dart`: `bundleRootUrl`), so
     * a base URL that already carried it would ask for that path twice. This is asserted rather
     * than trusted because the wrong version reads perfectly plausibly.
     */
    expect(DEFAULT_BUNDLE_BASE_URL).not.toContain('bundles/');
    expect(DEFAULT_BUNDLE_BASE_URL.endsWith('/')).toBe(false);
  });

  it('is not the Firebase default bucket, which is the mistake this exists to stop', () => {
    // Measured: that host answers 404 NoSuchBucket to an unauthenticated client. It is the private
    // default bucket, and no shipped app can read it.
    expect(DEFAULT_BUNDLE_BASE_URL).not.toContain('firebasestorage.app');
    expect(BUNDLES_BUCKET).not.toContain('firebasestorage.app');
  });
});
