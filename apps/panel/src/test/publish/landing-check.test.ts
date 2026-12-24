/**
 * "Did it land?", answered rather than cautioned about.
 *
 * WHAT THIS REPLACED: every unexpected failure printed "It may have landed anyway — reload this
 * screen and check the release history before trying again." On 2026-09-15 that sentence was all a
 * real failed publish produced, and the true answer — nothing landed, the bucket held zero objects
 * for that project — was one unauthenticated GET away.
 *
 * THE CASE THAT MATTERS MOST is `landed-unrecorded`, and it is the reason Firestore cannot be the
 * source: `publish.ts` writes the bundle before it writes the release document, so a run that dies
 * between them leaves the apps holding a version the panel has no record of. A check that read
 * `publishedVersion` would report "nothing landed" about content that is live on every device, and
 * the natural next action — press Publish again — would spend a second version on it.
 */

import { describe, expect, it } from 'vitest';
import type { ServingReport } from '@locapush/shared';
import { describeLanding, verifyLanding } from '@/routes/publish/landing-check';

function published(version: number): ServingReport {
  return {
    manifestUrl:
      'https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles/bundles/p1/manifest.json',
    controlOk: true,
    state: 'published',
    problems: [],
    version,
    localeCount: 52,
  };
}

const NOT_PUBLISHED: ServingReport = {
  manifestUrl:
    'https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles/bundles/p1/manifest.json',
  controlOk: true,
  state: 'not-published',
  problems: [],
};

describe('what the bundle URL proves', () => {
  it('says nothing landed when the live version is the one the panel already had', () => {
    const verdict = verifyLanding({ recordedVersion: 11, report: published(11) });
    expect(verdict).toEqual({ kind: 'nothing-landed', liveVersion: 11 });
    expect(describeLanding(verdict)).toContain('Nothing landed');
    expect(describeLanding(verdict)).toContain('safe to try again');
  });

  it('says nothing landed on a project that has never published', () => {
    // The live case of 2026-09-15: publishedVersion 0, no manifest, zero objects in the bucket.
    const verdict = verifyLanding({ recordedVersion: 0, report: NOT_PUBLISHED });
    expect(verdict).toEqual({ kind: 'never-published' });
    expect(describeLanding(verdict)).toContain('never published');
  });

  it('says it DID land when the apps have a version the panel does not', () => {
    const verdict = verifyLanding({ recordedVersion: 11, report: published(12) });
    expect(verdict).toEqual({ kind: 'landed-unrecorded', liveVersion: 12 });
    const said = describeLanding(verdict);
    expect(said).toContain('It DID land');
    expect(said).toContain('v12');
    // The instruction is the OPPOSITE of retry, because retrying would publish a second version of
    // content the apps already hold.
    expect(said).toContain('Do not publish again');
  });

  it('names the disagreement when the record is ahead of the apps', () => {
    const verdict = verifyLanding({ recordedVersion: 12, report: published(11) });
    expect(verdict).toEqual({ kind: 'record-ahead', liveVersion: 11, recordedVersion: 12 });
    expect(describeLanding(verdict)).toContain('disagreeing');
  });

  it('names the worse disagreement: a record with a version and a bucket serving nothing', () => {
    const verdict = verifyLanding({ recordedVersion: 11, report: NOT_PUBLISHED });
    expect(verdict).toEqual({ kind: 'serving-nothing', recordedVersion: 11 });
    expect(describeLanding(verdict)).toContain('nothing to fetch');
  });
});

describe('what it refuses to conclude', () => {
  it('refuses to read anything when the negative control did not answer', () => {
    // `controlOk` false means a bucket that cannot exist did NOT answer `NoSuchBucket`, so a 404 on
    // the real manifest proves nothing — it could be a wrong bucket rather than an unpublished
    // project. Honouring the control is the difference between a measurement and a number.
    const verdict = verifyLanding({
      recordedVersion: 0,
      report: { ...NOT_PUBLISHED, controlOk: false },
    });
    expect(verdict.kind).toBe('unknown');
    expect(describeLanding(verdict)).toContain('could not be established');
  });

  it('refuses to conclude when the serving check itself failed', () => {
    const verdict = verifyLanding({
      recordedVersion: 3,
      report: undefined,
      callFailure: 'the serving check itself failed (internal)',
    });
    expect(verdict).toEqual({
      kind: 'unknown',
      why: 'the serving check itself failed (internal)',
    });
  });

  it('refuses to conclude from a manifest that carried no version', () => {
    // The property is DELETED rather than set to `undefined`: `exactOptionalPropertyTypes` is on,
    // and the shape being modelled is a manifest that carried no version field at all.
    const { version: _dropped, ...noVersion } = published(3);
    const verdict = verifyLanding({ recordedVersion: 3, report: noVersion });
    expect(verdict.kind).toBe('unknown');
  });

  it('names the problem kinds rather than saying "a problem occurred"', () => {
    const verdict = verifyLanding({
      recordedVersion: 3,
      report: {
        ...NOT_PUBLISHED,
        state: 'problem',
        problems: [{ kind: 'forbidden', url: 'https://x/manifest.json', status: 403 }],
      },
    });
    expect(verdict.kind).toBe('unknown');
    expect(describeLanding(verdict)).toContain('forbidden');
  });
});
