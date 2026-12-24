/**
 * What ships, and in what bytes.
 *
 * These are the rules a bundle is built by, tested without an emulator because
 * none of them needs one: `bundle-build.ts` is pure. The emulator suite in
 * `rules-tests/publish.test.ts` is left to prove that the bytes reached the
 * bucket, which is the only part of publishing a local unit test cannot see.
 */

import { describe, expect, it } from 'vitest';
import { localesWithNothingToShip, type TranslationStatus } from '@locapush/shared';
import {
  buildLocaleBundle,
  buildLocaleBundles,
  buildManifest,
  bundleLocales,
  bundleShipsLocale,
  hashBundleBody,
  localeDirection,
  renderBundle,
  serializeBundle,
  type BuildBundlesInput,
  type PublishableKey,
} from '../../src/publish/bundle-build';

function key(
  name: string,
  translations: Record<string, string>,
  status: Record<string, TranslationStatus>,
): PublishableKey {
  return { name, translations, status };
}

const project: Omit<BuildBundlesInput, 'keys'> = {
  sourceLocale: 'en',
  locales: ['tr', 'ar'],
  rtlLocales: ['ar'],
};

describe('which locales a bundle covers', () => {
  it('puts the source locale first and keeps the project order after it', () => {
    expect(bundleLocales('en', ['tr', 'de'])).toEqual(['en', 'tr', 'de']);
  });

  it('does not publish the source locale twice when it is also listed as a target', () => {
    expect(bundleLocales('en', ['tr', 'en', 'de'])).toEqual(['en', 'tr', 'de']);
  });

  it('publishes the source locale alone for a project with no targets', () => {
    expect(bundleLocales('en', [])).toEqual(['en']);
  });
});

describe('reading direction', () => {
  it("takes the project's own list for a target locale", () => {
    expect(localeDirection('ar', 'en', ['ar'])).toBe('rtl');
    expect(localeDirection('tr', 'en', ['ar'])).toBe('ltr');
  });

  it('lets the project override the catalogue: an rtl locale it did not list reads ltr', () => {
    // `ProjectDoc.rtlLocales` is the project's statement about its own targets,
    // and it wins. This is the case that proves the catalogue is not consulted
    // for a target locale.
    expect(localeDirection('he', 'en', [])).toBe('ltr');
  });

  it('falls back to the catalogue for the SOURCE locale, which rtlLocales cannot cover', () => {
    // `rtlLocales` is documented as a subset of `locales`, and `locales`
    // excludes the source, so an Arabic-source project has no way to say so.
    expect(localeDirection('ar', 'ar', [])).toBe('rtl');
    expect(localeDirection('en', 'en', [])).toBe('ltr');
  });
});

describe('a locale file', () => {
  const keys = [
    key(
      'app.home.title',
      { en: 'Home', tr: 'Ana sayfa', ar: '' },
      { en: 'source', tr: 'reviewed', ar: 'empty' },
    ),
    key(
      'app.home.subtitle',
      { en: 'Welcome', tr: '', ar: 'أهلا' },
      { en: 'source', tr: 'empty', ar: 'machine' },
    ),
  ];

  it('omits the empty cells and keeps the rest', () => {
    const tr = buildLocaleBundle({ ...project, keys }, 'tr');
    expect(tr.strings).toEqual({ 'app.home.title': 'Ana sayfa' });
    expect(tr.dir).toBe('ltr');
  });

  it('serialises to exactly three fields, in the order `bundle.ts` specifies', () => {
    // The wire format, asserted as BYTES rather than as a parsed object, because
    // field order is invisible to a parser and is part of the hash. The reader
    // lane is built against this literal string.
    expect(serializeBundle(buildLocaleBundle({ ...project, keys }, 'tr'))).toBe(
      '{"locale":"tr","dir":"ltr","strings":{"app.home.title":"Ana sayfa"}}',
    );
    // And no fourth field crept in under a different name: whatever the bundle
    // carries, it is these three and nothing else.
    expect(Object.keys(buildLocaleBundle({ ...project, keys }, 'tr'))).toEqual([
      'locale',
      'dir',
      'strings',
    ]);
  });

  it('carries the direction of its locale', () => {
    expect(buildLocaleBundle({ ...project, keys }, 'ar').dir).toBe('rtl');
  });

  it('is byte-identical however the keys arrived, because they are sorted', () => {
    const forwards = serializeBundle(buildLocaleBundle({ ...project, keys }, 'en'));
    const backwards = serializeBundle(
      buildLocaleBundle({ ...project, keys: [...keys].reverse() }, 'en'),
    );
    expect(forwards).toBe(backwards);
    // And it really is sorted, not merely stable: `subtitle` sorts before
    // `title`, which is the opposite of the fixture's own order.
    expect(forwards.indexOf('subtitle')).toBeLessThan(forwards.indexOf('title'));
  });

  it('hashes the same at every version, because a bundle cannot see the version', () => {
    // THE POINT OF THE WHOLE FORMAT, pinned at the cheapest level there is.
    // `BuildBundlesInput` has no `version` field, so this is true by
    // construction -- but "by construction" is exactly the kind of claim that
    // stops being true when somebody adds a field back, and the symptom would
    // be silent: correct bundles, and every install re-downloading every locale
    // on every publish. Measured before the change: identical Turkish hashed
    // `5e61837c` at v12 and `6158c4c0` at v13.
    //
    // Deliberately NOT expressed as "build at v12, build at v13": there is no
    // version to pass any more, so the test that would have caught a
    // reintroduction is the byte assertion above plus the end-to-end pin in
    // `rules-tests/publish.test.ts`, which publishes twice for real.
    const first = renderBundle(buildLocaleBundle({ ...project, keys }, 'tr'));
    const second = renderBundle(buildLocaleBundle({ ...project, keys: [...keys] }, 'tr'));
    expect(second.hash).toBe(first.hash);
    expect(second.body).toBe(first.body);
    // A control: the hash is not a constant that agrees with itself whatever it
    // is given. Change one string and it moves.
    const edited = renderBundle(
      buildLocaleBundle(
        {
          ...project,
          keys: [key('app.home.title', { tr: 'Ana ekran' }, { tr: 'reviewed' }), ...keys.slice(1)],
        },
        'tr',
      ),
    );
    expect(edited.hash).not.toBe(first.hash);
  });

  it('produces one file per locale, source first', () => {
    expect(buildLocaleBundles({ ...project, keys }).map((bundle) => bundle.locale)).toEqual([
      'en',
      'tr',
      'ar',
    ]);
  });
});

/**
 * Rule 3, the product owner's decision of 2026-09-15: a published bundle names only the locales it
 * can actually serve.
 *
 * What the old behaviour cost is not mainly the 40 bytes of
 * `{"locale":"nb","dir":"ltr","strings":{}}` plus its 114 bytes of manifest entry -- it is that
 * `Locapush.availableLocales` is built from the manifest, so a locale picker offered `nb` and choosing
 * it showed the app in the source language. An absent locale is handled by the SDK by design
 * (`resolveChain`, and `packages/locapush_flutter/test/absent_locale_test.dart` over a real `Locapush`), so
 * the fix is to not write the file.
 */
describe('a locale with nothing to ship', () => {
  const untranslated: Omit<BuildBundlesInput, 'keys'> = {
    sourceLocale: 'en',
    locales: ['tr', 'nb'],
    rtlLocales: [],
  };
  const keys = [key('app.a', { en: 'A', tr: 'A-tr' }, { en: 'source', tr: 'reviewed' })];

  it('is not built at all, so no file and no manifest entry name it', () => {
    // `nb` is a target of this project and no key carries a Turkish-style string for it. The old
    // builder produced a third bundle with an empty `strings`; the rule is that it produces two.
    expect(buildLocaleBundles({ ...untranslated, keys }).map((bundle) => bundle.locale)).toEqual([
      'en',
      'tr',
    ]);
    const manifest = buildManifest({
      version: 3,
      publishedAt: new Date('2026-09-15T11:13:54.187Z'),
      sourceLocale: 'en',
      rendered: buildLocaleBundles({ ...untranslated, keys }).map(renderBundle),
    });
    expect(Object.keys(manifest.locales).sort()).toEqual(['en', 'tr']);
    expect(manifest.locales.nb).toBeUndefined();
  });

  it('SELF-CORRECTS: one translated string, and the locale is in the bundle', () => {
    // The half that makes the omission a statement about the content rather than about the
    // project's settings. Nobody has to re-add the locale -- the same builder, the same project,
    // one more string.
    const translated = [
      ...keys,
      key('app.b', { en: 'B', nb: 'B-nb' }, { en: 'source', nb: 'machine' }),
    ];
    const bundles = buildLocaleBundles({ ...untranslated, keys: translated });
    expect(bundles.map((bundle) => bundle.locale)).toEqual(['en', 'tr', 'nb']);
    expect(bundles.find((bundle) => bundle.locale === 'nb')?.strings).toEqual({ 'app.b': 'B-nb' });
  });

  it('is omitted for the SHIPPING rule, not for a count of empty statuses', () => {
    // A blank string under a `reviewed` status is the malformed cell `shipsString` refuses: the app
    // would paint an empty box. A locale whose only cell is that one ships nothing, so it is
    // omitted -- and a status-bucket count would have called it translated.
    const malformed = [key('app.a', { en: 'A', nb: '' }, { en: 'source', nb: 'reviewed' })];
    expect(
      buildLocaleBundles({ ...untranslated, keys: malformed }).map((bundle) => bundle.locale),
    ).toEqual(['en']);
  });

  it('never drops the SOURCE locale, even when the project has no keys at all', () => {
    // The exemption, asserted on the case that actually reaches it. Every fallback chain ends at
    // the source locale and the manifest's `sourceLocale` has to name an entry the manifest
    // carries, so an empty project publishes exactly one file rather than none.
    const empty = buildLocaleBundles({ ...untranslated, keys: [] });
    expect(empty.map((bundle) => bundle.locale)).toEqual(['en']);
    expect(empty[0]?.strings).toEqual({});
    // And the predicate says so directly, not as a side effect of having strings.
    expect(bundleShipsLocale({ locale: 'en', dir: 'ltr', strings: {} }, 'en')).toBe(true);
    expect(bundleShipsLocale({ locale: 'nb', dir: 'ltr', strings: {} }, 'en')).toBe(false);
  });

  it('drops exactly the locales the PANEL predicts it will, over the same keys', () => {
    // Two ends, one rule. The Publish screen names the omitted targets before the button is
    // pressed, out of `localesWithNothingToShip` in `@locapush/shared`; this builder decides it over the
    // rendered strings. Both stand on `shipsString`, and this is the assertion that they agree --
    // the same shape of check `bundle.ts`'s header argues for, made against the code rather than
    // against today's data.
    const project = { ...untranslated, locales: ['tr', 'nb', 'da'], keys };
    const built = new Set(buildLocaleBundles(project).map((bundle) => bundle.locale));
    const predicted = localesWithNothingToShip(project.keys, {
      sourceLocale: project.sourceLocale,
      locales: project.locales,
    });
    expect(predicted).toEqual(['nb', 'da']);
    expect(project.locales.filter((locale) => !built.has(locale))).toEqual(predicted);
  });
});

describe('the manifest entry for a locale', () => {
  const rendered = renderBundle(
    buildLocaleBundle(
      { ...project, keys: [key('a.b', { ar: 'أهلا بالعالم' }, { ar: 'reviewed' })] },
      'ar',
    ),
  );

  it('counts BYTES, not characters', () => {
    // Arabic is multi-byte in UTF-8: a character count would understate every
    // non-ASCII locale, which is most of them.
    expect(rendered.bytes).toBeGreaterThan(rendered.body.length);
    expect(rendered.bytes).toBe(Buffer.byteLength(rendered.body, 'utf8'));
  });

  it('hashes to 8 hex characters of the body, and changes when the body does', () => {
    expect(rendered.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(hashBundleBody('a')).not.toBe(hashBundleBody('b'));
    expect(hashBundleBody(rendered.body)).toBe(rendered.hash);
  });
});

describe('the manifest', () => {
  // Arabic carries a string because this block's subject is what a manifest ENTRY says -- path,
  // hash, bytes, direction -- and rule 3 would otherwise leave the project's only rtl locale out of
  // the manifest entirely. The omission itself is asserted above, where it is the subject.
  const keys = [
    key(
      'a.b',
      { en: 'Hi', tr: 'Selam', ar: 'مرحبا' },
      { en: 'source', tr: 'reviewed', ar: 'reviewed' },
    ),
  ];
  const rendered = buildLocaleBundles({ ...project, keys }).map(renderBundle);
  const manifest = buildManifest({
    version: 7,
    publishedAt: new Date('2026-09-10T08:30:00.000Z'),
    sourceLocale: 'en',
    rendered,
  });

  it('names every locale at a version-relative path', () => {
    expect(Object.keys(manifest.locales).sort()).toEqual(['ar', 'en', 'tr']);
    expect(manifest.locales.tr?.path).toBe('7/tr.json');
  });

  it('records the source locale and the publish instant', () => {
    expect(manifest.sourceLocale).toBe('en');
    expect(manifest.version).toBe(7);
    expect(manifest.publishedAt).toBe('2026-09-10T08:30:00.000Z');
  });

  it('carries the hash, bytes and direction each entry was rendered with', () => {
    const arabic = rendered.find((file) => file.locale === 'ar');
    expect(manifest.locales.ar).toEqual({
      path: '7/ar.json',
      hash: arabic?.hash,
      bytes: arabic?.bytes,
      dir: 'rtl',
    });
  });
});
