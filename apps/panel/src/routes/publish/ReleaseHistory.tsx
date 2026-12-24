import { useEffect, useId, useRef } from 'react';
import { formatCount } from '@/project/project-identity';
import { formatReleaseDate, releaseLabel, type ReleaseRecord } from '@/routes/publish/releases';

const ROW = 'grid grid-cols-[minmax(80px,max-content)_130px_1fr_auto_auto] items-center';

/**
 * One release, and — on the row being rolled back to — the confirm panel `2f`
 * draws inside the row rather than in a dialog.
 *
 * The confirm is inline on purpose: it names a specific row, and a modal would
 * cover the list the person is choosing from.
 */
function ReleaseRow({
  release,
  active,
  confirming,
  busy,
  onRequestRollback,
  onCancel,
  onConfirm,
}: {
  release: ReleaseRecord;
  active: boolean;
  confirming: boolean;
  busy: boolean;
  onRequestRollback: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const promptId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);

  // Focus follows the panel that has just appeared. Without this the keyboard
  // caret stays on a `Roll back` button that is now describing a question
  // rendered below it, and the question is never announced.
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  const canRollBack = !active && release.version >= 1;

  return (
    <li
      className={
        confirming
          ? 'bg-row-selected border-border-hairline border-b'
          : 'border-border-hairline border-b last:border-b-0'
      }
    >
      <div className={ROW}>
        <span className="px-3 py-2.5 font-mono text-[12.5px] font-semibold whitespace-nowrap">
          {releaseLabel(release)}
        </span>
        <span className="text-muted-foreground px-3 py-2.5 text-[12px]">
          {release.publishedAt === null ? '—' : formatReleaseDate(release.publishedAt)}
        </span>
        <span className="text-faint px-3 py-2.5 text-[12px]">
          {/* A release with no note is not given one. The artboard's rows all carry
              human notes because they are mock data; a real release only has one
              if somebody typed it into the publish card (decision A2). */}
          {release.note ?? ''}
        </span>
        <span className="text-muted-foreground px-3 py-2.5 font-mono text-[11.5px] whitespace-nowrap">
          {formatCount(release.keyCount)} keys
        </span>
        <span className="px-3 py-1.5">
          {active ? (
            <span className="bg-status-reviewed text-status-reviewed-foreground rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold whitespace-nowrap">
              Active
            </span>
          ) : canRollBack ? (
            <button
              type="button"
              disabled={busy || confirming}
              onClick={onRequestRollback}
              aria-label={`Roll back to v${String(release.version)}`}
              className="border-primary-tint-strong text-primary-ink hover:bg-primary-tint cursor-pointer rounded-md border bg-white px-2.5 py-1 text-[11.5px] font-semibold whitespace-nowrap disabled:cursor-default disabled:opacity-50"
            >
              Roll back
            </button>
          ) : null}
        </span>
      </div>

      {confirming && (
        <div
          role="group"
          aria-labelledby={promptId}
          className="border-primary-tint-strong mx-3 mb-2.5 flex flex-wrap items-center gap-3.5 rounded-lg border bg-white px-3.5 py-3"
        >
          <p
            id={promptId}
            className="text-muted-foreground min-w-[280px] flex-1 text-[12.5px] leading-relaxed"
          >
            {/*
              THE ARTBOARD'S COPY IS WRONG HERE AND THIS IS THE CORRECTION.

              `2f` says "v2.13 becomes the active release" and "Your 23 draft
              changes are kept and stay unpublished". Neither is what happens.

              Decision A4 and `docs/ARCHITECTURE.md`: a rollback COPIES the old locale files
              forward into a NEW version and points the manifest at that, because
              the SDK applies a manifest only when its version is greater than
              the one it has cached — an app already on v14 would ignore a
              manifest that said v11, which is exactly the population a rollback
              exists for. And since 2026-09-10 `rollbackProject` also recomputes
              `dirty` in BOTH directions against the content it is restoring, so
              the unpublished count does not stay put: every key the draft has
              moved past v11 on is marked unpublished again, and the number in
              the header goes UP.
            */}
            <b className="text-foreground font-semibold">Roll back to v{release.version}?</b> A new
            release is published carrying v{release.version}&apos;s strings — v{release.version}{' '}
            itself does not become active again, because an app that already has a newer version
            ignores an older one. Apps pick the new release up on next launch. Every key that has
            changed since v{release.version} is marked unpublished again, so the count above can go
            up.
          </p>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="border-input hover:bg-accent cursor-pointer rounded-md border bg-white px-3 py-1.5 text-[12px] font-medium disabled:cursor-default disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            ref={confirmRef}
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy}
            className="bg-primary hover:bg-primary-hover cursor-pointer rounded-md px-3 py-1.5 text-[12px] font-semibold text-white disabled:cursor-default disabled:opacity-50"
          >
            {busy ? 'Rolling back…' : `Roll back to v${String(release.version)}`}
          </button>
        </div>
      )}
    </li>
  );
}

/**
 * The release history of `2f`: every release newest first, the live one badged
 * `Active`, and a `Roll back` on each older one.
 *
 * The `Active` row is decided by `ProjectDoc.publishedVersion` and not by "the
 * first row", because those are different facts and only one of them is the
 * truth: the project document names the version the manifest points at, while
 * the top row is merely the highest number in a collection. A publish that died
 * after writing its release document would put a row above the active one, and
 * badging that row Active would offer a rollback TO the version already live —
 * which `rollbackProject` refuses with `failed-precondition`, after the user
 * had every reason to expect it to work.
 */
export function ReleaseHistory({
  releases,
  publishedVersion,
  confirmingVersion,
  busy,
  onRequestRollback,
  onCancelRollback,
  onConfirmRollback,
}: {
  releases: readonly ReleaseRecord[];
  publishedVersion: number;
  /** The version whose confirm panel is open, or `null`. */
  confirmingVersion: number | null;
  /** True while a publish or a rollback is in flight; every control here waits for it. */
  busy: boolean;
  onRequestRollback: (version: number) => void;
  onCancelRollback: () => void;
  onConfirmRollback: (version: number) => void;
}) {
  if (releases.length === 0) {
    return (
      <p className="border-border bg-card text-muted-foreground rounded-xl border px-3.5 py-3 text-[12px]">
        No releases yet. The first publish creates v1.
      </p>
    );
  }

  return (
    <ul className="border-border bg-card list-none overflow-hidden rounded-xl border p-0">
      {releases.map((release) => (
        <ReleaseRow
          key={release.id}
          release={release}
          active={release.version === publishedVersion}
          confirming={confirmingVersion === release.version}
          busy={busy}
          onRequestRollback={() => {
            onRequestRollback(release.version);
          }}
          onCancel={onCancelRollback}
          onConfirm={() => {
            onConfirmRollback(release.version);
          }}
        />
      ))}
    </ul>
  );
}
