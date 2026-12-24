/**
 * Turning one row of the mapping table back into a {@link MappingEntry}.
 *
 * `lib/import/mapping` proposes a mapping and validates one; changing a mapping
 * is this screen's job, and it is exactly two operations: encode a target as a
 * `<select>` value, and put a chosen target back into the entry it belongs to.
 */

import { badgeFor, type MappingEntry, type MappingTarget } from '@/lib/import/mapping';

/** A target as one `<option value>`; `locale:pt-BR` keeps the code intact. */
export function targetKey(target: MappingTarget): string {
  return target.kind === 'locale' ? `locale:${target.locale}` : target.kind;
}

/**
 * The inverse.
 *
 * Anything unrecognised becomes _Ignore column_ rather than throwing: the option
 * list is built from the project, and a project whose locales changed under an
 * open screen must not crash it. `ignore` is also the only safe fallback — it
 * reads no cells.
 */
export function targetFromKey(value: string): MappingTarget {
  if (value === 'key') return { kind: 'key' };
  if (value === 'description') return { kind: 'description' };
  if (value.startsWith('locale:')) return { kind: 'locale', locale: value.slice('locale:'.length) };
  return { kind: 'ignore' };
}

/**
 * The mapping with one column re-pointed.
 *
 * Only the column the user touched changes. Clearing another column that claims
 * the same target would be a second, invisible edit — `validateMapping` reports
 * a duplicate locale by name instead, which is a sentence the user can act on.
 */
export function withTarget(
  mapping: readonly MappingEntry[],
  index: number,
  target: MappingTarget,
): MappingEntry[] {
  return mapping.map((entry) =>
    entry.index === index ? { ...entry, target, badge: badgeFor(target) } : entry,
  );
}
