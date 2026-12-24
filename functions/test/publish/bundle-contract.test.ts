/**
 * The bundle contract, at the level of the pure builder: the Cobalt fixture rendered by exactly the
 * functions `publishProject` calls, in exactly that order. See `bundle-contract-snapshot.ts` for the
 * two snapshot files and what changing them means; `rules-tests/bundle-contract.test.ts` holds a
 * real publish through the Storage emulator to the same two files.
 */
import { describe, expect, it } from 'vitest';
import type { BundleManifest, LocaleBundle } from '@locapush/shared';
import { COBALT_PROJECT, cobaltKeys } from '../../../scripts/fixtures/cobalt.mjs';
import {
  buildLocaleBundles,
  buildManifest,
  renderBundle,
  serializeManifest,
  type PublishableKey,
} from '../../src/publish/bundle-build';
import {
  CONTENT_SNAPSHOT,
  CONTRACT_PUBLISHED_AT,
  SHAPE_SNAPSHOT,
  bundleContent,
  bundleShape,
  type PublishedBundle,
} from './bundle-contract-snapshot';

/** The fixture's v3 keys, as the builder receives them. */
function cobaltPublishable(): PublishableKey[] {
  return cobaltKeys(3).map(({ name, translations, status }) => ({ name, translations, status }));
}

/** The fixture's v3, rendered the way `publishProject` renders it. */
function renderCobalt(keys: readonly PublishableKey[] = cobaltPublishable()): PublishedBundle {
  const bundles = buildLocaleBundles({
    sourceLocale: COBALT_PROJECT.sourceLocale,
    locales: COBALT_PROJECT.locales,
    rtlLocales: COBALT_PROJECT.rtlLocales,
    keys,
  });
  const rendered = bundles.map(renderBundle);
  // Parsed back from the serialised text, because the serialised text is what an app receives.
  const manifest = JSON.parse(
    serializeManifest(
      buildManifest({
        version: 3,
        publishedAt: CONTRACT_PUBLISHED_AT,
        sourceLocale: COBALT_PROJECT.sourceLocale,
        rendered,
      }),
    ),
  ) as BundleManifest;
  const locales = Object.fromEntries(
    rendered.map((file) => [file.locale, JSON.parse(file.body) as LocaleBundle]),
  );
  return { manifest, locales };
}

describe('the bundle contract (pure builder)', () => {
  const bundle = renderCobalt();

  it('renders the fixture it claims to: 6 locales, 50 source strings', () => {
    // Liveness control: a snapshot of an empty bundle would be a contract about nothing.
    expect(Object.keys(bundle.manifest.locales)).toEqual(['en', 'tr', 'es', 'de', 'fr', 'ar']);
    expect(Object.keys(bundle.locales.en?.strings ?? {})).toHaveLength(50);
  });

  it('has exactly the committed shape: no field added, removed or renamed at any depth', async () => {
    await expect(bundleShape(bundle)).toMatchFileSnapshot(SHAPE_SNAPSHOT);
  });

  it('has exactly the committed content, hashes included', async () => {
    await expect(bundleContent(bundle)).toMatchFileSnapshot(CONTENT_SNAPSHOT);
  });

  /*
   * Item 3 (ruling): deprecated keys stay in the published bundle. The key is handed to the
   * builder carrying `deprecated: true`, the field as the panel stores it, and must come out in
   * every locale with its values, the file byte-identical to the committed snapshot.
   */
  it('a deprecated key still ships, with its values, and the snapshot does not move', async () => {
    const keys = cobaltPublishable();
    const targets = ['en', ...COBALT_PROJECT.locales];
    // A key with text in every locale, so "it ships" is checked in all six files.
    const retired = keys.find((key) =>
      targets.every((locale) => (key.translations[locale] ?? '') !== ''),
    );
    expect(retired).toBeDefined();
    if (retired === undefined) return;
    const marked = keys.map((key) => (key === retired ? { ...key, deprecated: true } : key));
    expect(marked.filter((key) => 'deprecated' in key)).toHaveLength(1);

    const published = renderCobalt(marked);
    for (const locale of targets) {
      expect(published.locales[locale]?.strings[retired.name]).toBe(retired.translations[locale]);
    }
    expect(bundleContent(published)).toBe(bundleContent(bundle));
    await expect(bundleContent(published)).toMatchFileSnapshot(CONTENT_SNAPSHOT);
  });

  it('the shape check sees a renamed field at depth (control)', () => {
    const renamed = structuredClone(bundle);
    const entry = renamed.manifest.locales.tr as unknown as Record<string, unknown>;
    entry.sha = entry.hash;
    delete entry.hash;
    expect(bundleShape(renamed)).not.toBe(bundleShape(bundle));
    expect(bundleShape(renamed)).toContain('manifest.locales.*.sha: string');
  });
});
