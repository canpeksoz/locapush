/**
 * Choosing the next version number.
 *
 * A version is ONE MONOTONIC INTEGER, rendered `v15` (design-conflict report
 * A1). There is no major/minor, and a rollback still moves forward, because the
 * SDK applies a manifest only when its version is GREATER than the one it has
 * cached. Anything that went backwards would be invisible to exactly the
 * clients that most need it -- the ones already carrying the bad release.
 *
 * The number is therefore not "the last release plus one". It is one past the
 * highest version any of the three records knows about, because each of them
 * can be the only one that knows:
 *
 *   - `ProjectDoc.publishedVersion` is the panel's truth, and it is written
 *     LAST in a publish. A run that died after the manifest leaves it behind.
 *   - `manifest.version` is the apps' truth, and it is written second. A run
 *     that died before it leaves it behind.
 *   - A version DIRECTORY in the bucket is written first, and a run that died
 *     during the locale files leaves one that neither of the other two ever
 *     names.
 *
 * Taking the maximum is what makes every one of those partial states heal on
 * the next publish instead of colliding with an immutable directory. Gaps in
 * the sequence are the price, and they are the right price: a gap is visible
 * and harmless, while reusing a number means writing into a directory that is
 * supposed to never change.
 */

/**
 * One past the highest number any record knows, and never less than 1.
 *
 * `NEVER_PUBLISHED_VERSION` is 0, so a project that has never published gets
 * v1 from the same expression rather than from a special case. Non-finite and
 * negative candidates are ignored rather than trusted: they can only come from
 * a malformed document, and one of them could otherwise drag the next version
 * down onto a directory that already exists.
 */
export function nextVersion(candidates: readonly number[]): number {
  let highest = 0;
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate)) continue;
    const value = Math.trunc(candidate);
    if (value > highest) highest = value;
  }
  return highest + 1;
}
