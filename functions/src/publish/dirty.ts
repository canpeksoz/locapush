/**
 * Which keys are unpublished AFTER A ROLLBACK -- recomputed in BOTH directions.
 *
 * THE PROBLEM THIS EXISTS FOR, in the product owner's words (2026-09-10): after
 * a rollback to v11 the live content is v11 while the keys in Firestore are at
 * v12 state, so everything that changed between them is unpublished again.
 * Leaving the count at zero would tell the user everything is published while
 * the app is serving older copy.
 *
 * WHAT "DIFFERS" IS MEASURED AGAINST. The locale files the rollback COPIED
 * FORWARD -- the bytes that are about to be live -- and nothing else. Not a
 * snapshot, and not the restored release document: a `ReleaseDoc` records
 * `keyCount`, `coverage` and a diff, none of which can say what any individual
 * key shipped. This is the same choice `diff.ts` makes for the same reason, so
 * the release's diff and the dirty flags are two readings of one artefact
 * rather than two definitions of what shipped.
 *
 * ONLY TRANSLATIONS COUNT, and that is not a preference -- it is what
 * a `LocaleBundle` carries. `locale`, `dir` and `strings`, and nothing else.
 * (It carried a fourth field, `v`, until that was dropped for making the
 * manifest's hash useless -- see `bundle.ts`. Nothing here depended on it.) `KeyDoc.dirty`'s own doc comment states the rule in one sentence, and
 * this module is written to satisfy it exactly: a key whose description or tags
 * changed since v11 ships the same bytes and is NOT marked here. The comparison
 * physically cannot see those fields -- {@link DirtyCandidateKey} is
 * `PublishableKey` plus an id and the current flag -- so widening the rule by
 * accident is not available.
 *
 * ABSENCE IS THE `empty` STATE. `bundle-build.ts` rule 1 omits a key from a
 * locale whose cell is `empty`, so "the bundle has no string for `tr`" and "the
 * key's `tr` is empty" are the SAME shipped state and are not a difference. A
 * cell that was empty at v11 and now carries text is a difference, and so is
 * the reverse -- the app stops falling back, or starts.
 *
 * WHY THIS CLEARS FLAGS AS WELL AS SETTING THEM, which reverses what this file
 * used to argue. The old asymmetry -- set only, never clear -- rested on a claim
 * that a key matching the restored bundle could still be legitimately dirty for
 * a reason invisible here, because `tags`, `type` and `placeholders` set the
 * flag. That claim came from a stale line in `docs/backlog.md` and it is FALSE
 * against the code: measured 2026-09-10, every site in `apps/panel/src/lib/keys.ts`
 * that writes `dirty: true` is `writeCellEdit`, `useCellEdit`, `writeCreateKey`
 * or `writeMarkReviewed`, and `writeKeyDetails` -- the metadata path -- gates on
 * `changesPublishedBundle`, which is `translationChanged`. No metadata edit
 * dirties anything. So the product owner's ruling stands on measured ground:
 * `dirty` means exactly "content differs from the published bundle", and a
 * rollback recomputes it. Setting where the content differs and leaving a stale
 * `true` where it no longer does would make the panel demand a publish that
 * would ship no new bytes.
 *
 * WHAT THAT COSTS, stated because it is a real behaviour change and not a
 * refactor: a status-only edit -- `machine` -> `reviewed` -- sets `dirty` today
 * (`writeMarkReviewed`) and changes no bundle byte, because {@link shipsString}
 * only asks whether a status is `empty` or a misplaced `source`. A rollback
 * therefore CLEARS a flag that "mark reviewed" set. That follows from the rule
 * rather than working around it, and the only thing it costs is a
 * `ReleaseDoc.coverage` snapshot that a publish would have recorded: the
 * statuses themselves are untouched in Firestore and every in-project screen
 * computes coverage live. Pinned by `rules-tests/publish.test.ts`, "clears the
 * flag a MARK REVIEWED set, because the bundle bytes are identical".
 *
 * A KEY THAT HAS BEEN DELETED SINCE THE TARGET RELEASE cannot appear here: the
 * loop is over the key documents that exist now, and a deleted key has none.
 * Its strings are in the restored bundle and in no draft, which is a real
 * difference between what ships and what the panel holds, and there is no
 * document to carry a flag for it. The consequence is stated rather than
 * hidden: after a rollback across a deletion the count is one short, and the
 * only thing that removes those strings from the bundle is the next ordinary
 * publish. The user can still reach zero -- the count is over keys that exist,
 * and every one of them can be made to agree with the live bundle.
 */

// `shipsString` is `@locapush/shared`'s, not this directory's: the panel's Publish
// screen counts shipping locales with the same function, and a predicate two
// ends ask has to be one function -- see `bundle.ts`'s header.
import { shipsString } from '@locapush/shared';
import type { PublishableKey } from './bundle-build';
import { sameAcrossLocales, stringsByKey, type LocaleStrings } from './diff';

/** A key document as the rollback path holds it: what it ships, plus its current flag. */
export interface DirtyCandidateKey extends PublishableKey {
  /** The document id, which is also the key name -- see `loadKeys`. */
  id: string;
  dirty: boolean;
}

/**
 * One `KeyDoc.dirty` write: which document, and the value going into it.
 *
 * The value travels WITH the id rather than beside the list, because a
 * recomputation writes `true` to some ids and `false` to others in the same run.
 * A single flag next to a list of ids could only describe a run that moved every
 * flag the same way, which is what a publish does and a rollback no longer does.
 */
export interface DirtyWrite {
  id: string;
  dirty: boolean;
}

/**
 * What one key would ship right now, locale by locale.
 *
 * Built through {@link shipsString}, the same predicate the bundle builder
 * filters on, so this map and the strings a publish would write agree by
 * construction. A locale the key does not ship is ABSENT from the map rather
 * than present as `''` -- exactly as `diff.ts` reads a bundle -- because that is
 * what makes an `empty` cell and an omitted key compare equal.
 *
 * The locales come from `translations` rather than from the project document:
 * {@link shipsString} returns false for anything without a non-empty string, so
 * every locale that could possibly ship has an entry there, and reading the
 * project's locale list here would make the answer depend on a list that may
 * have changed since the release being compared against.
 */
export function shippedStrings(key: PublishableKey, sourceLocale: string): Map<string, string> {
  const shipped = new Map<string, string>();
  for (const [locale, text] of Object.entries(key.translations)) {
    if (shipsString(key, locale, sourceLocale)) shipped.set(locale, text);
  }
  return shipped;
}

/**
 * Every `dirty` flag a rollback has to move, given the content it is restoring.
 *
 * TWO STEPS, and they are different things. What the flag SHOULD say is the
 * product decision: `true` exactly when the key's current strings differ from
 * the content about to go live, `false` exactly when they agree. Whether that
 * value is WRITTEN is only an economy -- a key already carrying the right answer
 * is skipped, because re-writing `true` over `true` costs a Firestore write on
 * every key of a 5,000-key project and changes nothing an app or the panel can
 * observe. A project whose draft matches the release being restored therefore
 * costs ZERO key writes, which is what makes the returned list, and nothing
 * else, the honest answer to "how many flags did this rollback move".
 *
 * The order is the order the keys were read, and each id appears at most once:
 * the loop visits each key document exactly once and pushes at most one write
 * for it, so no batch below can contain two updates to the same document.
 */
export function recomputeDirtyFlags(
  restored: LocaleStrings,
  keys: readonly DirtyCandidateKey[],
  sourceLocale: string,
): DirtyWrite[] {
  const before = stringsByKey(restored);
  const writes: DirtyWrite[] = [];
  for (const key of keys) {
    const wasShipped = before.get(key.name) ?? new Map<string, string>();
    // A key created since the target release has an empty `wasShipped`, so any
    // string it carries makes it differ. One that carries no shippable string
    // at all compares equal to nothing-was-shipped, which is correct: it puts
    // no bytes in any bundle either way, so there is nothing about it to
    // publish.
    const dirty = !sameAcrossLocales(wasShipped, shippedStrings(key, sourceLocale));
    if (dirty === key.dirty) continue;
    writes.push({ id: key.id, dirty });
  }
  return writes;
}
