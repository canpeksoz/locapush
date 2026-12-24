/**
 * The sentences this screen says about a release, kept out of the component so
 * they can be tested on their content rather than through a render.
 *
 * Every number in here is one the panel actually holds: the counts come off the
 * loaded keys or off the callable's own response, never off
 * `ReleaseDoc.coverage` (a snapshot of what coverage WAS) and never off an
 * assumption about what a publish does to the draft.
 */

import {
  localesWithNothingToShip,
  resolveLocale,
  NEVER_PUBLISHED_VERSION,
  type KeyState,
  type ReleaseOutcome,
} from '@locapush/shared';
import { formatCount } from '@/project/project-identity';

function plural(count: number, one: string, many: string): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

/** `a`, `a and b`, `a, b and c` — one spelling of an English list for every sentence here. */
function listOf(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;
}

/**
 * How many omitted locales are worth naming before the sentence becomes a list.
 *
 * Four, the same number `CoverageCard` shows rows for, and for the same reason it gives: a sentence
 * that names 41 locales is the Settings locale list printed into a paragraph. Above this the count
 * carries the news and the locale list is one click away on the Keys grid.
 */
export const NAMED_OMITTED_LIMIT = 4;

/** `Norwegian Bokmål (nb)`, falling back to the bare code for a locale the catalogue lacks. */
function localeLabel(locale: string): string {
  const name = resolveLocale(locale)?.englishName;
  return name === undefined ? locale : `${name} (${locale})`;
}

export interface OmittedLocalesInput {
  /** Every key of the project, as the screen already holds them for coverage. */
  keys: readonly KeyState[];
  sourceLocale: string;
  /** The project's TARGET locales, i.e. `ProjectDoc.locales`. */
  locales: readonly string[];
}

/**
 * Which targets this project cannot publish yet, said BEFORE the button is pressed.
 *
 * WHAT IT IS FOR, in one sentence: "I added the locale in the panel and it is not in the bundle"
 * is a question this screen can answer before it is asked. Since 2026-09-15 a publish writes no
 * file and no manifest entry for a target no key ships a string in (`bundle-build.ts`, rule 3), so
 * a locale can be on the project and absent from the release, and nothing on this screen used to
 * say so.
 *
 * THE PREDICTION IS `localesWithNothingToShip`, THE PUBLISHER'S OWN RULE, and not a count of
 * `empty` statuses. `coverageByLocale` would answer this question too and would answer it
 * differently for a blank string under a `reviewed` status or a stray `source` status on a target
 * — the exact disagreement `bundle.ts`'s header records the screen having shipped once already.
 *
 * Empty for a project with no keys at all: every target is untranslated then, and naming 52 of
 * them under a sentence that already says "this project has no keys yet" buries the one thing to
 * do about it.
 */
export function untranslatedTargets(input: OmittedLocalesInput): string[] {
  if (input.keys.length === 0) return [];
  return localesWithNothingToShip(input.keys, {
    sourceLocale: input.sourceLocale,
    locales: input.locales,
  });
}

/**
 * The sentence under the Publish button that names them, or `''` when every target ships.
 *
 * It says the reason and it says that the reason expires: a locale is not excluded by a setting
 * and nobody has to come back and re-add it, it joins the bundle on its first translated string.
 *
 * DELIBERATELY UNLIKE THE OUTCOME SENTENCE a few pixels away, which counts "N keys in M locale
 * FILES, the source included". This one counts TARGET LOCALES, says they are NOT in the bundle, and
 * names them. Two unlabelled locale counts on one screen is the confusion that wording was settled
 * to end (see {@link describeReleaseOutcome}); a third number here has to say what it counts.
 */
export function untranslatedTargetsConsequence(input: OmittedLocalesInput): string {
  const omitted = untranslatedTargets(input);
  if (omitted.length === 0) return '';
  const subject = plural(omitted.length, 'target locale', 'target locales');
  const names =
    omitted.length <= NAMED_OMITTED_LIMIT ? ` — ${listOf(omitted.map(localeLabel))} —` : ',';
  const them = omitted.length === 1 ? 'it' : 'them';
  return `${subject} will not be in the bundle${names} because nothing is translated in ${them} yet. A locale joins the bundle as soon as it gets its first translation.`;
}

/**
 * The same omission, read off a release that has already landed: the project's targets minus the
 * bundle's locales.
 *
 * NO WIRE FIELD CARRIES THIS, and none should. `ReleaseOutcome.locales` is every locale in the
 * bundle and the panel holds `ProjectDoc.locales`, so the difference is a subtraction over two
 * values that are already on this screen — checked before it was relied on. A second field
 * restating it could disagree with the list it was derived from.
 */
export function omittedTargetLocales(
  bundleLocales: readonly string[],
  projectLocales: readonly string[],
  sourceLocale: string,
): string[] {
  return projectLocales.filter(
    (locale) => locale !== sourceLocale && !bundleLocales.includes(locale),
  );
}

export interface PublishConsequenceInput {
  /** Every key the project holds, loaded. */
  keyCount: number;
  /** Keys marked `dirty`, i.e. the header's "23 unpublished changes" (decision A3). */
  unpublishedCount: number;
  publishedVersion: number;
  sourceLocale: string;
}

/**
 * The line under the Publish button, from `2f`: what pressing it does, when it
 * reaches the app, and what happens to strings that are not translated.
 *
 * FOUR CASES, NOT ONE, because the artboard draws only the middle of them:
 *
 * - **nothing to publish from** — the project holds no keys, so there is no
 *   release to make. The button is disabled and this says why.
 * - **never published** — decision A1's `publishedVersion === 0`. There is no
 *   "changes since" to count against, so the sentence names the whole project.
 *   It also does not say "23 changes": every key of a never-published project is
 *   unpublished, whatever its `dirty` flag happens to hold.
 * - **changes waiting** — the artboard's own sentence, with the real count.
 * - **nothing changed** — refused rather than allowed, and this is the one
 *   product line worth stating out loud: a release that ships identical bytes
 *   still bumps the version for every installed app, which is the same argument
 *   `rollback.ts` makes when it refuses a rollback to the live version. `2g`'s
 *   "Everything is published" empty state is the design's own answer here.
 */
export function publishConsequence(input: PublishConsequenceInput): string {
  const fallback = resolveLocale(input.sourceLocale)?.englishName ?? input.sourceLocale;
  const tail = `Apps pick it up on next launch. Untranslated strings fall back to ${fallback}.`;

  if (input.keyCount === 0) {
    return 'This project has no keys yet. Add or import some before publishing.';
  }
  if (input.publishedVersion === NEVER_PUBLISHED_VERSION) {
    return `Publishes all ${plural(input.keyCount, 'key', 'keys')} over the air for the first time. ${tail}`;
  }
  if (input.unpublishedCount === 0) {
    return `Nothing has changed since v${String(input.publishedVersion)}. Publishing again would ship the same strings under a new version number, which every installed app would download.`;
  }
  return `Pushes ${plural(input.unpublishedCount, 'change', 'changes')} over the air. ${tail}`;
}

/** `14 added, 6 changed and 3 removed`, or `no keys added, changed or removed`. */
function describeDiff(diff: ReleaseOutcome['diff']): string {
  const parts: string[] = [];
  if (diff.added > 0) parts.push(`${formatCount(diff.added)} added`);
  if (diff.changed > 0) parts.push(`${formatCount(diff.changed)} changed`);
  if (diff.removed > 0) parts.push(`${formatCount(diff.removed)} removed`);
  if (parts.length === 0) return 'no keys added, changed or removed';
  return listOf(parts);
}

/**
 * What landed, said in the numbers the callable measured server-side.
 *
 * A PUBLISH AND A ROLLBACK ARE REPORTED DIFFERENTLY BECAUSE THEY MOVE THE
 * UNPUBLISHED COUNT IN OPPOSITE DIRECTIONS, and the rollback's direction is the
 * one that will surprise someone. `rollbackProject` recomputes `dirty` against
 * the content it restores, so a rollback can leave MORE keys unpublished than
 * before it ran — the app is serving older strings than the draft. Saying
 * "rolled back" and nothing else would leave the header's count looking broken.
 *
 * `version` reads 0 only when the response did not carry one (see `readOutcome`),
 * and the sentence then declines to name a version rather than printing `v0`.
 */
export function describeReleaseOutcome(
  outcome: ReleaseOutcome,
  /**
   * The project's targets this release's bundle does not carry, from {@link omittedTargetLocales}.
   *
   * REQUIRED, with no default. An optional `= []` would let a second caller produce a sentence that
   * silently omits the clause — the same shape as every other quiet fallback this repo has had to
   * remove. A caller that genuinely has nothing to subtract passes `[]` and says so.
   */
  omittedTargets: readonly string[],
): string {
  const named = outcome.version > 0 ? `v${String(outcome.version)}` : 'a new version';
  /*
   * "LOCALE FILES, THE SOURCE INCLUDED" rather than "locales", because this screen prints a SECOND
   * locale count a few pixels away and the two are different sets. Measured on the first real
   * release, 2026-09-15: the manifest holds 53 entries — `en` plus 52 targets — while the coverage
   * card reads `0 of 52`, which counts targets only. Both numbers were right and neither said which
   * it was, and a screen showing 52 and 53 with no distinguishing label is a wrong belief waiting
   * to be formed.
   *
   * `ReleaseOutcome.locales` is documented as "every locale in the bundle, source locale first", so
   * naming the files is what the number actually counts. The count of targets is NOT derived here
   * by subtracting one: that would be arithmetic on an assumption about the bundle's contents, and
   * the coverage card already prints the target count from the project's own list.
   */
  const contents = `${plural(outcome.keyCount, 'key', 'keys')} in ${plural(outcome.locales.length, 'locale file', 'locale files')}, the source included`;

  if (outcome.rolledBackTo !== undefined) {
    const marked = outcome.markedDirtyKeys ?? 0;
    const head = `Rolled back to v${String(outcome.rolledBackTo)}, published as ${named} — ${contents}.`;
    if (marked === 0 && outcome.clearedDirtyKeys === 0) {
      return `${head} The unpublished count is unchanged. Apps pick it up on next launch.`;
    }
    const moved: string[] = [];
    if (marked > 0) {
      moved.push(
        `${plural(marked, 'key', 'keys')} ${marked === 1 ? 'is' : 'are'} unpublished again, because the draft has moved past what this release restores`,
      );
    }
    if (outcome.clearedDirtyKeys > 0) {
      moved.push(
        `${plural(outcome.clearedDirtyKeys, 'key', 'keys')} now ${outcome.clearedDirtyKeys === 1 ? 'matches' : 'match'} what is live again`,
      );
    }
    return `${head} ${moved.join(', and ')}. Apps pick it up on next launch.`;
  }

  /*
   * WHAT IS NOT IN IT, and only on a publish.
   *
   * A rollback republishes an OLD bundle, and a target missing from that bundle may be missing
   * because it was untranslated then, or because the project did not have it at all yet — the
   * subtraction cannot tell those apart, and the sentence below states a reason. So a rollback says
   * nothing about omitted locales rather than guessing at one. The publish path is measured
   * against the bundle this same run just built from today's keys, where the reason is exactly
   * rule 3.
   *
   * It names TARGET LOCALES THAT ARE NOT THERE, against a `contents` that counts LOCALE FILES that
   * are — a distinction the two numbers on this screen already had to make once.
   */
  const missing =
    omittedTargets.length === 0
      ? ''
      : ` ${plural(omittedTargets.length, 'target locale', 'target locales')} ${omittedTargets.length === 1 ? 'is' : 'are'} not in this release, because nothing is translated in ${omittedTargets.length === 1 ? 'it' : 'them'} yet${omittedTargets.length <= NAMED_OMITTED_LIMIT ? `: ${listOf(omittedTargets.map(localeLabel))}` : ''}.`;

  return `Published ${named} — ${contents}, ${describeDiff(outcome.diff)}. ${plural(outcome.clearedDirtyKeys, 'key', 'keys')} no longer ${outcome.clearedDirtyKeys === 1 ? 'waits' : 'wait'} to be published.${missing} Apps pick it up on next launch.`;
}
