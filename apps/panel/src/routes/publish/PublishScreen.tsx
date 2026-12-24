import { useMemo, useState } from 'react';
import { NEVER_PUBLISHED_VERSION, type ReleaseOutcome } from '@locapush/shared';
import { db, functions } from '@/lib/firebase';
import { useKeys, type KeyRecord } from '@/lib/keys';
import { useProject } from '@/project/project-context';
import { formatCount } from '@/project/project-identity';
import { CoverageCard } from '@/routes/publish/CoverageCard';
import { ReleaseHistory } from '@/routes/publish/ReleaseHistory';
import { ReleaseLandingCheck } from '@/routes/publish/ReleaseLandingCheck';
import { UnpublishedChanges } from '@/routes/publish/UnpublishedChanges';
import {
  describeReleaseOutcome,
  omittedTargetLocales,
  publishConsequence,
  untranslatedTargetsConsequence,
} from '@/routes/publish/publish-copy';
import {
  describeCallableError,
  landingCheckApplies,
  usePublishRelease,
  useRollbackRelease,
} from '@/routes/publish/publish-callables';
import { publishedLine, useReleases, type ReleaseRecord } from '@/routes/publish/releases';

/** Stable empty arrays, so a pending query does not invalidate every memo each render. */
const NO_KEYS: readonly KeyRecord[] = [];
const NO_RELEASES: readonly ReleaseRecord[] = [];

/** The design's small uppercase caption, as `2d` and `2e` label a group of controls. */
const CAPTION =
  'text-subtle-foreground mb-1.5 block text-[10.5px] font-semibold tracking-[.5px] uppercase';

/**
 * The Publish tab: `2f`'s layout carrying `1e`'s sidebar (decision B7).
 *
 * THE CHAIN THIS SCREEN EXISTS TO CLOSE, end to end: the button below calls
 * `publishRelease` in `europe-west1`, which checks membership, builds one bundle
 * per locale that has something to serve — a target nothing is translated into
 * is left out, which is what the sentence under the button names — writes them
 * into a new immutable version directory, points the
 * manifest at it and records the release — and this screen then invalidates the
 * keys, the project document, the header's unpublished-count aggregate and the
 * release history, so every number on screen is re-read from what actually
 * landed rather than predicted.
 *
 * WHAT IS COMPUTED HERE AND WHAT IS NOT.
 *
 * Coverage and the unpublished count are computed LIVE, from the keys this
 * screen already holds through the same `useKeys` query the Keys grid uses —
 * one listener, one cache entry, no second read. `ReleaseDoc.coverage` is never
 * consulted: it is a snapshot for the two screens that do not load keys.
 *
 * The release DIFF is not computed here at all. Added / changed / removed is a
 * comparison against the bytes in Storage, which only the Function can see, so
 * the numbers appear on a release AFTER it is published rather than as a
 * prediction before it. See `UnpublishedChanges` for what the list shows instead.
 *
 * ROLLBACK'S DIRECTION IS THE THING TO GET RIGHT. Since 2026-09-10 a rollback
 * recomputes `dirty` in both directions, so the unpublished count can go UP
 * after one — the app is serving older content than the draft. Nothing on this
 * screen assumes a release drives the count to zero: the count is re-read from
 * the keys, and the success banner names the number of keys the rollback put
 * back into it.
 */
export function PublishScreen() {
  const { projectId, project } = useProject();
  const keysQuery = useKeys(db, projectId);
  const releasesQuery = useReleases(db, projectId);
  const publish = usePublishRelease(functions, projectId);
  const rollback = useRollbackRelease(functions, projectId);

  const [note, setNote] = useState('');
  const [confirmingVersion, setConfirmingVersion] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<ReleaseOutcome | null>(null);

  const keys = keysQuery.data ?? NO_KEYS;
  const releases = releasesQuery.data ?? NO_RELEASES;

  // The same predicate the header's `count()` aggregate uses, over keys this
  // screen has already loaded in full for coverage (decision A3). Same flag,
  // same unit — keys touched, not cell edits — so the two cannot disagree.
  const unpublishedCount = useMemo(() => keys.filter((key) => key.dirty).length, [keys]);

  /*
   * WHICH TARGETS THIS PROJECT CANNOT PUBLISH YET, computed here for the same reason coverage is:
   * over the keys this screen already holds, with the publisher's own rule. A target no key ships
   * a string in gets no file and no manifest entry (`bundle-build.ts`, rule 3), so it can be on
   * the project and absent from the release — and this screen is where that is answerable before
   * the press rather than afterwards in a manifest.
   */
  const untranslated = useMemo(
    () =>
      untranslatedTargetsConsequence({
        keys,
        sourceLocale: project.sourceLocale,
        locales: project.locales,
      }),
    [keys, project.locales, project.sourceLocale],
  );

  /*
   * The same set after the fact, by SUBTRACTION rather than by a new wire field: the outcome
   * carries every locale in the bundle and the project carries every target, and both are already
   * on this screen. See `omittedTargetLocales`.
   */
  const omittedAfterRelease = useMemo(
    () =>
      outcome === null
        ? []
        : omittedTargetLocales(outcome.locales, project.locales, project.sourceLocale),
    [outcome, project.locales, project.sourceLocale],
  );

  const publishedVersion = project.publishedVersion;
  const neverPublished = publishedVersion === NEVER_PUBLISHED_VERSION;

  // The version the manifest points at, not the highest row: see `ReleaseHistory`.
  const activeRelease = useMemo(
    () => releases.find((release) => release.version === publishedVersion) ?? null,
    [releases, publishedVersion],
  );

  const busy = publish.isPending || rollback.isPending;
  const failure = publish.error ?? rollback.error;
  const failedAction = publish.error !== null ? 'publish' : 'rollback';
  /*
   * A key for the landing check, so a SECOND failure re-runs it rather than leaving the first
   * verdict on screen. `failureCount` moves on every failed attempt; the error object itself may be
   * identical between two attempts and would not.
   */
  const failureAttempt = publish.failureCount + rollback.failureCount;

  const keysReady = !keysQuery.isPending && keysQuery.error === null;
  const canPublish =
    keysReady && !busy && keys.length > 0 && (neverPublished || unpublishedCount > 0);

  /**
   * The number on the button.
   *
   * A PREDICTION, and the only one on this screen. The real next version is
   * `nextVersion([publishedVersion, manifest.version, ...directories])` inside
   * the Function, which steps over an orphan directory left by a publish that
   * died mid-run — something the panel cannot see. `publishedVersion + 1` is
   * right in every case but that one, the artboard's button carries a version,
   * and the success banner names the version that ACTUALLY landed, so a
   * disagreement corrects itself in the same click.
   */
  const nextVersionLabel = `v${String(publishedVersion + 1)}`;

  const startPublish = () => {
    setOutcome(null);
    setConfirmingVersion(null);
    rollback.reset();
    publish.mutate(
      { note },
      {
        onSuccess: (result) => {
          setOutcome(result);
          // The note belonged to the release that has just landed; leaving it in
          // the field would silently attach it to the next one as well.
          setNote('');
        },
      },
    );
  };

  const startRollback = (toVersion: number) => {
    setOutcome(null);
    publish.reset();
    rollback.mutate(
      { toVersion, note },
      {
        onSuccess: (result) => {
          setOutcome(result);
          setConfirmingVersion(null);
          setNote('');
        },
      },
    );
  };

  return (
    <section className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid w-full max-w-[1100px] grid-cols-1 items-start gap-7 px-6 pt-8 pb-12 lg:grid-cols-[1fr_360px]">
        <div className="min-w-0">
          <h1 className="mb-1 text-[17px] font-semibold">
            {neverPublished
              ? 'Nothing published yet'
              : `Changes since v${String(publishedVersion)}`}
          </h1>
          <p className="text-muted-foreground mb-3.5 text-[12.5px]">
            {neverPublished
              ? 'This project has no releases. The first publish creates v1.'
              : publishedLine(activeRelease?.publishedAt ?? null, new Date())}
          </p>

          {/* Success is a `status` and failure an `alert`, the same split
              `ImportScreen`'s commit report uses: one is worth reading when you
              get to it, the other interrupts. */}
          {outcome !== null && (
            <p
              role="status"
              className="bg-status-reviewed text-status-reviewed-foreground mb-3.5 rounded-lg px-3.5 py-2.5 text-[12px] leading-relaxed"
            >
              {describeReleaseOutcome(outcome, omittedAfterRelease)}
            </p>
          )}
          {failure !== null && (
            <div
              role="alert"
              className="border-destructive-border bg-destructive-tint text-destructive mb-3.5 space-y-1.5 rounded-lg border px-3.5 py-2.5 text-[12px] leading-relaxed"
            >
              <span className="block">{describeCallableError(failure, failedAction)}</span>
              {/* THE OUTCOME, MEASURED. The sentence above says what went wrong; this asks the
                  bundle URL whether the release is live, because for several codes — `internal`
                  most of all, which is also what a request that never reached the server looks
                  like — the error cannot tell. `landing-check.ts` carries the argument for why
                  Firestore alone cannot answer it. */}
              {landingCheckApplies(failure) && (
                <ReleaseLandingCheck
                  functions={functions}
                  projectId={projectId}
                  recordedVersion={publishedVersion}
                  attempt={failureAttempt}
                />
              )}
            </div>
          )}

          {keysQuery.isPending ? (
            <p className="text-muted-foreground text-[12px]">
              Reading this project&apos;s keys, so the unpublished changes and the coverage below
              are counted from what is actually stored…
            </p>
          ) : keysQuery.error !== null ? (
            <p className="text-destructive text-[12px]" role="alert">
              Could not read this project&apos;s keys, so nothing here can be counted:{' '}
              {keysQuery.error.message}
            </p>
          ) : unpublishedCount === 0 && !neverPublished ? (
            <EverythingPublished publishedVersion={publishedVersion} keyCount={keys.length} />
          ) : (
            <UnpublishedChanges
              keys={keys}
              sourceLocale={project.sourceLocale}
              locales={project.locales}
            />
          )}

          <h2 className="mt-6.5 mb-2.5 text-[15px] font-semibold">Release history</h2>
          {releasesQuery.isPending ? (
            <p className="text-muted-foreground text-[12px]">Reading the release history…</p>
          ) : releasesQuery.error !== null ? (
            <p className="text-destructive text-[12px]" role="alert">
              Could not read the release history, so no rollback can be offered:{' '}
              {releasesQuery.error.message}
            </p>
          ) : (
            <ReleaseHistory
              releases={releases}
              publishedVersion={publishedVersion}
              confirmingVersion={confirmingVersion}
              busy={busy}
              onRequestRollback={(version) => {
                setOutcome(null);
                publish.reset();
                rollback.reset();
                setConfirmingVersion(version);
              }}
              onCancelRollback={() => {
                setConfirmingVersion(null);
              }}
              onConfirmRollback={startRollback}
            />
          )}
        </div>

        <div className="flex flex-col gap-4 lg:sticky lg:top-5">
          {keysQuery.isPending ? (
            <p className="border-border bg-card text-muted-foreground rounded-xl border p-[18px] text-[12px]">
              Counting coverage…
            </p>
          ) : keysQuery.error !== null ? null : (
            <CoverageCard
              keys={keys}
              sourceLocale={project.sourceLocale}
              locales={project.locales}
            />
          )}

          <section
            aria-labelledby="publish-heading"
            className="border-border bg-card rounded-xl border p-[18px]"
          >
            <h2 id="publish-heading" className="sr-only">
              Publish this project
            </h2>

            {/*
              The release note (decision A2): the design has notes in the release
              history and nowhere to type one, and this is the "somewhere". It is
              optional, and `maxLength` is the callable's own cap
              (`optionalNote` refuses over 1,000 characters), so the field cannot
              compose a request the server will reject.

              It sits above the button rather than beside it because the button
              is full-width in both artboards, and because it applies to a
              rollback too — a rollback publishes a release, and that release
              deserves the same "why" as any other.
            */}
            <label className={CAPTION} htmlFor="release-note">
              What changed? (optional)
            </label>
            <input
              id="release-note"
              type="text"
              value={note}
              maxLength={1000}
              disabled={busy}
              onChange={(event) => {
                setNote(event.target.value);
              }}
              placeholder="Stats screen strings, paywall copy pass"
              className="border-input bg-muted placeholder:text-placeholder focus-visible:border-primary mb-3 w-full rounded-md border px-2.5 py-1.5 text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-[rgba(76,91,212,.14)]"
            />

            <button
              type="button"
              disabled={!canPublish}
              aria-busy={publish.isPending}
              onClick={startPublish}
              className="bg-primary hover:bg-primary-hover w-full cursor-pointer rounded-lg py-2.5 text-[14px] font-semibold text-white disabled:cursor-default disabled:opacity-50"
            >
              {publish.isPending ? 'Publishing…' : `Publish ${nextVersionLabel}`}
            </button>
            <p className="text-faint mt-2.5 text-center text-[11.5px] leading-relaxed">
              {keysQuery.isPending
                ? 'Counting what is waiting to be published…'
                : publishConsequence({
                    keyCount: keys.length,
                    unpublishedCount,
                    publishedVersion,
                    sourceLocale: project.sourceLocale,
                  })}
            </p>
            {/* Its own paragraph under the consequence line rather than a clause inside it: it is
                about the project's LOCALES, while the sentence above is about its keys, and it is
                absent entirely from a project whose every target ships. */}
            {!keysQuery.isPending && untranslated !== '' && (
              <p className="text-faint mt-2 text-center text-[11.5px] leading-relaxed">
                {untranslated}
              </p>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}

/**
 * `2g`'s "Everything is published" state, which until now was the one artboard
 * with nowhere to live (visual pass #22).
 *
 * It appears only when the project HAS published and nothing is waiting. The
 * release history stays on screen underneath it, because this is exactly the
 * state somebody arrives in when they need to roll back.
 */
function EverythingPublished({
  publishedVersion,
  keyCount,
}: {
  publishedVersion: number;
  keyCount: number;
}) {
  return (
    <div className="border-border bg-card flex items-start gap-3 rounded-xl border px-4 py-5">
      <span
        aria-hidden="true"
        className="bg-status-reviewed text-status-reviewed-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold"
      >
        ✓
      </span>
      <div>
        <h2 className="text-[13.5px] font-semibold">Everything is published</h2>
        <p className="text-muted-foreground mt-1 text-[12.5px] leading-relaxed">
          Apps are on v{publishedVersion}, carrying all {formatCount(keyCount)}{' '}
          {keyCount === 1 ? 'key' : 'keys'}. Nothing is waiting to be published.
        </p>
      </div>
    </div>
  );
}
