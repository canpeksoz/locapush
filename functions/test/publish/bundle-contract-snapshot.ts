/**
 * The bundle contract (brief section 7.4): what the Flutter SDK reads, pinned as two committed files.
 *
 * The published bundle is the one interface in this system that ships to devices nobody can update
 * on demand, so its SHAPE may not drift by accident: `packages/locapush_flutter` parses these exact
 * fields. Two snapshots, compared by two suites:
 *
 *   `__contract__/bundle-shape.txt`   every field path with its JSON type, data-keyed maps collapsed
 *                                     to `*`. This is the contract: any added, removed or renamed
 *                                     field at any depth changes a line here.
 *   `__contract__/cobalt-bundle.json` the whole Cobalt fixture bundle (manifest + every locale file),
 *                                     keys sorted. It pins the VALUES as well, including the content
 *                                     hashes, so a change in how bytes are serialised shows up too.
 *
 * Readers: `bundle-contract.test.ts` next door (the pure builder) and
 * `rules-tests/bundle-contract.test.ts` (a real publish into the Storage emulator, read back over
 * HTTP the way an app reads it). Both must produce the SAME two files.
 *
 * CHANGING EITHER FILE IS A FORMAT CHANGE. Per the brief, the commit that updates them starts with
 * `bundle:` and adds a note to `docs/DECISIONS.md`.
 */
import type { BundleManifest, LocaleBundle } from '@locapush/shared';

/** The fixed instant both suites publish at, so `publishedAt` is part of the snapshot. */
export const CONTRACT_PUBLISHED_AT = new Date('2026-11-05T00:00:00.000Z');

export const SHAPE_SNAPSHOT = '__contract__/bundle-shape.txt';
export const CONTENT_SNAPSHOT = '__contract__/cobalt-bundle.json';

/** Everything an app downloads for one version: the manifest and each locale file it names. */
export interface PublishedBundle {
  manifest: BundleManifest;
  locales: Record<string, LocaleBundle>;
}

/**
 * Objects whose KEYS are data (locale codes, key names), not field names. Their children are
 * described once, under `*`, so adding a key to the project is not a contract change.
 */
const DATA_KEYED = new Set(['manifest.locales', 'locales', 'locales.*.strings']);

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** One line per field path, `path: type`, sorted. */
export function bundleShape(bundle: PublishedBundle): string {
  const lines = new Set<string>();
  const walk = (value: unknown, path: string): void => {
    if (path !== '') lines.add(`${path}: ${typeOf(value)}`);
    if (typeof value !== 'object' || value === null) return;
    const entries = Array.isArray(value)
      ? value.map((item, index) => [String(index), item] as const)
      : Object.entries(value);
    for (const [key, child] of entries) {
      const segment = DATA_KEYED.has(path) || Array.isArray(value) ? '*' : key;
      walk(child, path === '' ? segment : `${path}.${segment}`);
    }
  };
  walk(bundle, '');
  return `${[...lines].sort().join('\n')}\n`;
}

/** Recursively sort object keys, so the snapshot is independent of serialisation order. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
  );
}

/** The whole bundle as sorted, indented JSON. */
export function bundleContent(bundle: PublishedBundle): string {
  return `${JSON.stringify(sortKeys(bundle), null, 2)}\n`;
}
