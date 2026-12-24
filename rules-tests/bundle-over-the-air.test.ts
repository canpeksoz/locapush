/**
 * The over-the-air path, end to end: `publishProject` writes, and a client
 * reads the bytes back over HTTP with no credentials at all.
 *
 * WHY THIS SUITE EXISTS SEPARATELY FROM `publish.test.ts`. That suite proves
 * the publisher's half -- the bytes landed at the right paths, the manifest
 * describes them, the cache headers are on the objects -- and it proves it
 * through the Admin SDK, which is the publisher reading its own writes back. It
 * is the right instrument for what it measures and it is not repeated here.
 * What no suite measured before this one is that the OTHER half agrees: that a
 * shipped app, holding no token, can construct the paths `bundle.ts` specifies,
 * fetch them, and find exactly what the manifest promised. Two finished halves
 * meeting nowhere is the failure this repo has now found thirteen times, and
 * `packages/shared/src/bundle.ts` is the seam between these two.
 *
 * SO EVERY READ BELOW GOES THROUGH `fetchAsClient`, which holds no Firebase
 * app. The Admin SDK appears in this file only to SET UP a project and to run
 * the publisher; nothing is asserted through it.
 *
 * WHICH HTTP SURFACE, AND WHY IT MOVED ON 2026-09-11. Published bundles left
 * the default Firebase bucket for `__FIREBASE_PROJECT_ID__-bundles`, a plain GCS bucket
 * made public by an `allUsers` IAM binding, and the default bucket's
 * `storage.rules` is now deny-all. So the reads below go to the emulator's
 * GCS-style path, `/{bucket}/{object path}`, which is the shape `wire.dart`
 * builds and which -- like production's `storage.googleapis.com` -- does not
 * consult `storage.rules`. They used to go to `/v0/b/{bucket}/o/{encoded}`,
 * which does. `bundle-client.ts` carries the measurements and the full
 * argument.
 *
 * THE CONTROLS COME FIRST, and they are not decoration. An HTTP read is easy to
 * get wrong in a way that passes: a 404 body run through a lenient parser is an
 * object that satisfies a weak assertion, and a suite pointed at the wrong
 * surface reports on a bucket nobody ships from. The first describe block below
 * shows this exact code path returning 200 for a published object and 404 for
 * one that was never published, shows the URL it built having the real-slash
 * shape the SDK builds, and shows the SAME object answering 200 here and 403
 * over the Firebase surface -- which is what pins this reader to the
 * IAM-governed surface rather than the rules-governed one. If someone quietly
 * moves it back to `/v0`, that last control goes red.
 *
 * WHAT THIS SUITE NO LONGER MEASURES, stated plainly because the old version of
 * it did. It does not measure read AUTHORIZATION any more. The surface it reads
 * ignores credentials entirely, so "an app with no token can fetch this" is true
 * here by construction and proves nothing about production, where the same
 * permission comes from an IAM binding the emulator cannot model. That half is
 * recorded in `DEPLOY.md` -- the binding, and the anonymous requests measured
 * against the live bucket -- and the default bucket's deny-all is pinned in
 * `storage.test.ts`. What remains here, and what this file is for, is that the
 * bytes, paths, hashes, byte counts and cache headers agree between the
 * publisher and an INDEPENDENT reader holding no Firebase app.
 *
 * WHAT IT STILL CANNOT PROVE beyond that. The three ways `DEPLOY.md` records
 * the emulator being more permissive than production -- composite indexes, the
 * 500-write batch limit, `ifGenerationMatch` -- are all writes, and this file
 * only reads. And the emulator is not a CDN: it returns the `Cache-Control` it
 * was given, so what is proved here is that the header a cache would obey is the
 * one `bundle.ts` specifies -- not that any cache obeyed it.
 */

import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BUNDLE_CACHE_CONTROL,
  BUNDLE_HASH_LENGTH,
  MANIFEST_CACHE_CONTROL,
  localeBundlePath,
  localeBundleRelativePath,
  manifestPath,
  type BundleManifest,
  type LocaleBundle,
  type ManifestLocaleEntry,
} from '@locapush/shared';
import { publishProject } from '../functions/src/publish/publish';
import { rollbackProject } from '../functions/src/publish/rollback';
import type { PublishDeps } from '../functions/src/publish/publish';
import {
  adminBucket,
  adminDb,
  assertEmulated,
  seedKeys,
  seedProject,
  testProjectId,
  type SeededProject,
} from './publish-harness';
import {
  clientBundleBaseUrl,
  fetchAsClient,
  fetchOverFirebaseSurface,
  type ClientResponse,
} from './bundle-client';

const PUBLISHER = 'publisher-uid';
const AT = new Date('2026-09-10T09:00:00.000Z');

function deps(): PublishDeps {
  return { db: adminDb(), bucket: adminBucket(), now: () => AT };
}

/**
 * The `hash` in the manifest, recomputed from scratch.
 *
 * DELIBERATELY NOT `hashBundleBody`. Calling the publisher's own helper on both
 * sides would compare a value with itself and pass however wrong the format
 * was; the point of this suite is that an INDEPENDENT reader arrives at the
 * same string. So SHA-256 is taken over the raw octets that came off the wire,
 * which is what a Dart or Kotlin client has -- not over a string this process
 * decoded first -- and truncated to the length `bundle.ts` publishes as the
 * contract.
 */
function sha256Prefix(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, BUNDLE_HASH_LENGTH);
}

/**
 * A 200, or a failure naming the URL and what actually came back.
 *
 * It THROWS rather than returning a default, and that is the whole point: a
 * helper that shrugged off a 403 or a 404 and handed back an empty response
 * would let every assertion in this file pass against a bucket with nothing in
 * it. The controls at the top of this file exist to show it really does fail.
 */
function expectOk(response: ClientResponse): ClientResponse {
  if (response.status !== 200) {
    throw new Error(
      `Expected 200 from ${response.url}, got ${String(response.status)}: ${response.text.slice(0, 200)}`,
    );
  }
  return response;
}

/**
 * `BundleManifest`, checked at runtime.
 *
 * The interface is erased at compile time, so `JSON.parse(...) as
 * BundleManifest` asserts nothing whatsoever -- it would accept `{}`. An SDK in
 * another language has to validate the document it downloaded, and this is that
 * validation: if a field the format promises is missing or the wrong type, the
 * suite fails here rather than several assertions later with a confusing
 * `undefined`.
 */
function parseManifest(text: string): BundleManifest {
  const value = JSON.parse(text) as Record<string, unknown>;
  const problems: string[] = [];

  if (typeof value.version !== 'number') problems.push('version is not a number');
  if (typeof value.publishedAt !== 'string') problems.push('publishedAt is not a string');
  else if (Number.isNaN(Date.parse(value.publishedAt)))
    problems.push(`publishedAt ${value.publishedAt} is not an instant`);
  if (typeof value.sourceLocale !== 'string') problems.push('sourceLocale is not a string');
  if (typeof value.locales !== 'object' || value.locales === null)
    problems.push('locales is not an object');
  else {
    for (const [locale, entry] of Object.entries(value.locales)) {
      const field = entry as Record<string, unknown>;
      if (typeof field.path !== 'string') problems.push(`${locale}.path is not a string`);
      if (typeof field.hash !== 'string') problems.push(`${locale}.hash is not a string`);
      else if (field.hash.length !== BUNDLE_HASH_LENGTH)
        problems.push(`${locale}.hash is ${String(field.hash.length)} characters`);
      if (typeof field.bytes !== 'number') problems.push(`${locale}.bytes is not a number`);
      if (field.dir !== 'ltr' && field.dir !== 'rtl')
        problems.push(`${locale}.dir is ${String(field.dir)}`);
    }
  }

  if (problems.length > 0) {
    throw new Error(`The manifest does not match BundleManifest: ${problems.join('; ')}`);
  }
  return value as unknown as BundleManifest;
}

/** Fetch and validate the manifest the way a client that has never seen this project would. */
async function clientManifest(projectId: string): Promise<BundleManifest> {
  return parseManifest(expectOk(await fetchAsClient({ path: manifestPath(projectId) })).text);
}

/* -------------------------------------------------------------------------- */
/* The instrument's own controls                                              */
/* -------------------------------------------------------------------------- */

describe('the reader, before it is trusted to measure anything', () => {
  let project: SeededProject;
  /**
   * An object the deny-all `storage.rules` refuses to every client. It is here
   * to show which surface this reader is on: over `/v0` it 403s, over the
   * GCS-style path it does not.
   */
  const rulesDeniedPath = 'internal/over-the-air-control.txt';

  beforeAll(async () => {
    assertEmulated();
    project = await seedProject({
      projectId: testProjectId('ota-control'),
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      { name: 'app.a', sourceText: 'A', translations: { tr: 'A-tr' }, status: { tr: 'reviewed' } },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    await adminBucket().file(rulesDeniedPath).save('secret', { resumable: false });
  });

  it('reads a published locale file, so the path it builds is the one publish wrote', async () => {
    // The positive half of the control. Without it a suite of refusals would be
    // satisfied by a reader that fails at everything, including its subject.
    const response = await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') });
    expect(response.status).toBe(200);
    expect((JSON.parse(response.text) as LocaleBundle).strings['app.a']).toBe('A-tr');
  });

  it('builds the real-slash URL wire.dart builds, not a percent-encoded one', async () => {
    // `wire.dart` concatenates `{base}/bundles/{projectId}/{entryPath}`. The
    // Firebase surface cannot take that shape -- there the whole object path
    // collapses into ONE encoded segment -- so asserting the slashes survived
    // is the cheapest way to catch the reader drifting back onto it, and it is
    // the shape the shipped SDK is actually able to construct.
    const path = localeBundlePath(project.projectId, 1, 'tr');
    const response = await fetchAsClient({ path });
    expect(response.url).toBe(`${clientBundleBaseUrl()}/${path}`);
    expect(response.url).toContain(`/bundles/${project.projectId}/1/tr.json`);
    expect(response.url).not.toContain('%2F');
    expect(response.url).not.toContain('/o/');
  });

  it('sends no Authorization header on any ordinary read', async () => {
    const response = await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') });
    expect(response.sentHeaders).toEqual({});
  });

  it('returns 404 for a path under bundles/ that was never published', async () => {
    // The miss must be distinguishable from a hit. A helper that swallowed a
    // 404 and handed back an object would satisfy every "the file exists"
    // assertion in this file, which is the trap this control closes.
    //
    // The body is NOT asserted to be unparseable JSON, as it was when this ran
    // against `/v0`: measured 2026-09-11, this surface returns a JSON error
    // document, `{"error":{"code":404,...}}`. So the claim is the one that
    // actually matters -- it does not look like a bundle, and `expectOk`
    // refuses it rather than passing it on.
    const response = await fetchAsClient({
      path: localeBundlePath(project.projectId, 99, 'tr'),
    });
    expect(response.status).toBe(404);
    expect(JSON.parse(response.text)).not.toHaveProperty('strings');
    expect(() => expectOk(response)).toThrow(/404/);
  });

  it('is on the IAM-governed surface: an object storage.rules denies still comes back', async () => {
    // THE SURFACE PIN, and the control that replaced this suite's old "403
    // proves the rules are evaluated" one. Since 2026-09-11 the rules are
    // deny-all and bundles are served from a bucket governed by IAM, where
    // `storage.rules` is never consulted -- so the faithful emulator surface is
    // the one that ignores the rules, and a 200 for a rules-denied object is
    // what demonstrates this reader is on it. The same object over the Firebase
    // surface 403s, which is the half that makes this a comparison rather than
    // an assertion about one number.
    const asClient = await fetchAsClient({ path: rulesDeniedPath });
    const overFirebase = await fetchOverFirebaseSurface(rulesDeniedPath);

    expect(asClient.status).toBe(200);
    expect(asClient.text).toBe('secret');
    expect(overFirebase.status).toBe(403);
    expect(overFirebase.text).toContain('Permission denied');
    // Same object, same bucket, two surfaces: the difference is the surface and
    // not the path or a missing file.
    expect(overFirebase.url).not.toBe(asClient.url);
  });

  it('gets the same answer with an admin token as without, so its 200s are not privilege', async () => {
    // The credential control, inverted along with the surface. It used to show
    // a token turning a 403 into a 200; here it shows the token changing
    // NOTHING, which is the property production has for this bucket -- public
    // read by IAM, identical for everyone. `sentHeaders` differing between the
    // two calls is what proves the header was really attached in one of them
    // and really absent in the other, rather than both being the same request.
    const anonymous = await fetchAsClient({ path: rulesDeniedPath });
    const asAdmin = await fetchAsClient({
      path: rulesDeniedPath,
      authorization: 'Bearer owner',
    });

    expect(anonymous.sentHeaders).toEqual({});
    expect(asAdmin.sentHeaders).toEqual({ Authorization: 'Bearer owner' });
    expect(asAdmin.url).toBe(anonymous.url);
    expect(asAdmin.status).toBe(anonymous.status);
    expect(asAdmin.text).toBe(anonymous.text);
  });
});

/* -------------------------------------------------------------------------- */
/* A published release, read as a shipped app reads it                         */
/* -------------------------------------------------------------------------- */

describe('a client reads a release it has never seen', () => {
  let project: SeededProject;
  let manifest: BundleManifest;

  beforeAll(async () => {
    assertEmulated();
    project = await seedProject({
      projectId: testProjectId('ota-read'),
      sourceLocale: 'en',
      locales: ['tr', 'ar'],
      rtlLocales: ['ar'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.home.title',
        sourceText: 'Home',
        translations: { tr: 'Ana sayfa', ar: 'الرئيسية' },
        status: { tr: 'reviewed', ar: 'machine' },
      },
      {
        // `tr` is left as the hole `createKeyState` made it: status `empty`, no
        // string. This is the key that must be ABSENT from tr.json and PRESENT
        // in en.json -- the pair the SDK's fallback is built on.
        name: 'app.home.subtitle',
        sourceText: 'Welcome back',
        translations: { ar: 'مرحبا' },
        status: { ar: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    manifest = await clientManifest(project.projectId);
  });

  it('gets a manifest that parses against BundleManifest', () => {
    // `clientManifest` throws on a field that does not match, so reaching here
    // is half the assertion; the values are the other half.
    expect(manifest.version).toBe(1);
    expect(manifest.publishedAt).toBe(AT.toISOString());
    expect(manifest.sourceLocale).toBe('en');
    expect(Object.keys(manifest.locales).sort()).toEqual(['ar', 'en', 'tr']);
    // The source locale carries an entry of its own, not just a name. Without
    // it there is nothing for an SDK to fall back TO.
    expect(manifest.locales[manifest.sourceLocale]).toBeDefined();
  });

  it('finds a real file behind every ManifestLocaleEntry, at the path the entry names', async () => {
    for (const [locale, entry] of Object.entries(manifest.locales)) {
      // The entry's path is version-relative, so this is also the assertion
      // that a client can join it to the bundle root and land on the object.
      expect(entry.path, locale).toBe(localeBundleRelativePath(manifest.version, locale));
      const response = await fetchAsClient({ path: `bundles/${project.projectId}/${entry.path}` });
      expect(response.status, `${locale} at ${entry.path}`).toBe(200);
      expect((JSON.parse(response.text) as LocaleBundle).locale, locale).toBe(locale);
    }
  });

  it('recomputes each hash from the downloaded bytes and gets the string the manifest recorded', async () => {
    // The point of the whole suite. `hashBundleBody` is not called here: the
    // publisher and the reader must arrive at the same 8 hex characters
    // independently, or the manifest's change detection is a value comparing
    // itself.
    const seen: Record<string, string> = {};
    for (const [locale, entry] of Object.entries(manifest.locales)) {
      const response = expectOk(
        await fetchAsClient({ path: `bundles/${project.projectId}/${entry.path}` }),
      );
      expect(sha256Prefix(response.bytes), locale).toBe(entry.hash);
      seen[locale] = entry.hash;
    }
    // Three locales with different content must not share a hash: an assertion
    // that passed because every hash was the same constant would prove nothing.
    expect(new Set(Object.values(seen)).size).toBe(3);
  });

  it('finds `bytes` is the real byte length, wire and body agreeing', async () => {
    for (const [locale, entry] of Object.entries(manifest.locales)) {
      const response = expectOk(
        await fetchAsClient({ path: `bundles/${project.projectId}/${entry.path}` }),
      );
      expect(response.bytes.length, locale).toBe(entry.bytes);
      // `Content-Length` is what a download-progress indicator reads before the
      // body arrives, so the manifest's number has to match the wire's too.
      expect(Number(response.header('content-length')), locale).toBe(entry.bytes);
    }
    // Arabic is the check that `bytes` is not `String.length`: its strings are
    // multi-byte, so a character count would come in under the byte count.
    const arabic = manifest.locales.ar as ManifestLocaleEntry;
    const body = expectOk(
      await fetchAsClient({ path: `bundles/${project.projectId}/${arabic.path}` }),
    ).text;
    expect(arabic.bytes).toBeGreaterThan(body.length);
  });

  it('does not find a key whose target status is empty, but finds its source string', async () => {
    // The rule the SDK's fallback depends on, measured on the downloaded bytes
    // rather than on the builder's output: `bundle-build.ts` omits the key, so
    // the app looks it up, misses, and falls back to the source locale. A `""`
    // would draw a blank box instead.
    const turkish = JSON.parse(
      expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') })).text,
    ) as LocaleBundle;
    const english = JSON.parse(
      expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'en') })).text,
    ) as LocaleBundle;

    expect('app.home.subtitle' in turkish.strings).toBe(false);
    expect(english.strings['app.home.subtitle']).toBe('Welcome back');
    // The absence is about that one key, not an empty file: the key that DOES
    // have Turkish is there.
    expect(turkish.strings['app.home.title']).toBe('Ana sayfa');
    // And the file still carries what an SDK needs to render it -- which is
    // `locale`, `dir` and `strings`, and NOT the version: that is in the path
    // this request was built from and in the manifest, and a third copy in the
    // body is what made the manifest's hash useless (`bundle.ts`).
    expect(turkish.dir).toBe('ltr');
    expect(
      Object.keys(
        JSON.parse(
          expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') }))
            .text,
        ) as Record<string, unknown>,
      ),
    ).toEqual(['locale', 'dir', 'strings']);
    expect(
      (
        JSON.parse(
          expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'ar') }))
            .text,
        ) as LocaleBundle
      ).dir,
    ).toBe('rtl');
  });

  it('is served the two cache lifetimes bundle.ts specifies, over the wire', async () => {
    // An immutably cached MANIFEST would freeze every installed app on one
    // version for a year -- no release could reach them -- and a 60-second
    // locale file would make every launch re-download every locale. The two
    // headers are the difference, so they are asserted on the HTTP responses a
    // cache would actually see and not only on the objects' metadata (which is
    // what `publish.test.ts` checks, through the Admin SDK).
    const manifestResponse = expectOk(
      await fetchAsClient({ path: manifestPath(project.projectId) }),
    );
    const localeResponse = expectOk(
      await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') }),
    );

    expect(manifestResponse.header('cache-control')).toBe(MANIFEST_CACHE_CONTROL);
    expect(localeResponse.header('cache-control')).toBe(BUNDLE_CACHE_CONTROL);
    expect(MANIFEST_CACHE_CONTROL).not.toBe(BUNDLE_CACHE_CONTROL);
    expect(localeResponse.header('cache-control')).toContain('immutable');
    expect(manifestResponse.header('cache-control')).not.toContain('immutable');
    // Both are JSON to the client, charset included: an SDK that decoded these
    // by the header rather than by assumption would mangle `ana sayfa`'s
    // neighbours without it.
    expect(manifestResponse.header('content-type')).toBe('application/json; charset=utf-8');
    expect(localeResponse.header('content-type')).toBe('application/json; charset=utf-8');
  });
});

/* -------------------------------------------------------------------------- */
/* What a rollback looks like from the client's side                           */
/* -------------------------------------------------------------------------- */

describe('a client that already holds v2 is taken back to v1 by a rollback', () => {
  let project: SeededProject;
  /** The body of `1/tr.json`, fetched over HTTP before the rollback ran. */
  let versionOneTurkish: string;
  let manifest: BundleManifest;

  beforeAll(async () => {
    assertEmulated();
    project = await seedProject({
      projectId: testProjectId('ota-rollback'),
      sourceLocale: 'en',
      locales: ['tr', 'ar'],
      rtlLocales: ['ar'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.greeting',
        sourceText: 'Hello',
        translations: { tr: 'Merhaba', ar: 'مرحبا' },
        status: { tr: 'reviewed', ar: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    versionOneTurkish = expectOk(
      await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') }),
    ).text;

    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.greeting`)
      .update({ 'translations.tr': 'BOZUK ÇEVİRİ', dirty: true });
    await adminDb().doc(`projects/${project.projectId}`).update({ draftDirty: true });
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
      note: 'bad Turkish copy',
    });
    manifest = await clientManifest(project.projectId);
  });

  it('sees a manifest naming the NEW version, which is the only reason it applies at all', async () => {
    // An SDK applies a manifest only when its version beats the one it holds.
    // A rollback that repointed the manifest at v1 would be ignored by exactly
    // the installs carrying the bad v2, so the number going UP is the property
    // the rollback rests on.
    expect(manifest.version).toBe(3);
    for (const [locale, entry] of Object.entries(manifest.locales)) {
      expect(entry.path, locale).toBe(localeBundleRelativePath(3, locale));
    }
    const restored = JSON.parse(
      expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 3, 'tr') })).text,
    ) as LocaleBundle;
    expect(restored.strings['app.greeting']).toBe('Merhaba');
  });

  it('downloads v3 files that are BYTE-IDENTICAL to the v1 files they were copied from', async () => {
    // This used to be the weaker claim "identical after the version field",
    // checked by slicing a `{"v":1,` prefix off both bodies, because
    // `rollback.ts` re-stamped `v` when it copied. Nothing in a locale file
    // depends on the version it is stored under any more (`bundle.ts`), so the
    // rollback is a byte copy and the strongest claim is also the true one --
    // asserted whole, with no string surgery to get wrong.
    //
    // Measured on the DOWNLOADED bytes at both versions rather than by
    // re-serialising through `serializeBundle`: re-rendering with the
    // publisher's own serialiser would pass even if the serialiser had changed
    // under both files.
    const versionThreeTurkish = expectOk(
      await fetchAsClient({ path: localeBundlePath(project.projectId, 3, 'tr') }),
    ).text;

    // WHAT THIS DOES NOT CATCH, stated so the next reader does not over-trust
    // it: a rollback that RE-SERIALISED faithfully would also pass, because the
    // file it parses was produced by this very serialiser, so
    // `JSON.stringify({locale, dir, strings})` reproduces the bytes exactly.
    // Measured. The claim "it is a copy, not a re-render" needs a stored file
    // this build would not reproduce, and that is pinned in
    // `publish.test.ts` -- "copies bytes it could not have re-serialised". What
    // THIS one is for is the client's side: the file an app downloads at v3 is
    // the file it downloaded at v1, so an app holding either is holding the
    // same bytes.
    expect(versionThreeTurkish).toBe(versionOneTurkish);
    // A control: this is not two empty or two 404 bodies agreeing, and the
    // rollback really did change what is live -- v2, the release being rolled
    // back FROM, is different.
    expect(JSON.parse(versionThreeTurkish)).toMatchObject({
      locale: 'tr',
      strings: { 'app.greeting': 'Merhaba' },
    });
    expect(
      expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 2, 'tr') })).text,
    ).not.toBe(versionThreeTurkish);
  });

  it('finds the copied files still described by their own manifest entries', async () => {
    // The hash and the byte count are computed from the bytes being written,
    // which -- now that the copy is literal -- makes them EQUAL to v1's. That
    // equality is the change-detection property from the client's side: an app
    // that still holds the v1 Turkish file can see from v3's manifest that it
    // already has those bytes and skip the download entirely. It is asserted
    // here by recomputing from the wire rather than by trusting the publisher,
    // because an entry that never matched its file is the failure that would
    // make an SDK reject the release meant to rescue it.
    for (const [locale, entry] of Object.entries(manifest.locales)) {
      const response = expectOk(
        await fetchAsClient({ path: `bundles/${project.projectId}/${entry.path}` }),
      );
      expect(sha256Prefix(response.bytes), locale).toBe(entry.hash);
      expect(response.bytes.length, locale).toBe(entry.bytes);
    }
    // `dir` survived the copy: the manifest says `rtl` for Arabic in v3, as v1
    // did, rather than being recomputed from today's project settings.
    expect(manifest.locales.ar?.dir).toBe('rtl');
    // And the Turkish entry's hash is v1's hash, for v1's bytes -- the carry
    // forward a client gets for free from a rollback.
    expect(manifest.locales.tr?.hash).toBe(sha256Prefix(Buffer.from(versionOneTurkish, 'utf8')));
  });

  it('can still reach v1 and v2, which nothing deleted or rewrote', async () => {
    // A client that has not polled yet is still holding a manifest naming v1 or
    // v2, and its next locale fetch goes to that directory. `DEPLOY.md`'s
    // "never delete a published bundle version directory" is exactly this, from
    // the client's side.
    expect(
      expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') })).text,
    ).toBe(versionOneTurkish);
    expect(
      (
        JSON.parse(
          expectOk(await fetchAsClient({ path: localeBundlePath(project.projectId, 2, 'tr') }))
            .text,
        ) as LocaleBundle
      ).strings['app.greeting'],
    ).toBe('BOZUK ÇEVİRİ');
  });
});
