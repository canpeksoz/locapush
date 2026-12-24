/**
 * One button that asks whether what this project publishes is actually being served.
 *
 * IT IS HONEST ABOUT ITS SUBJECT, on the card and not in a tooltip. It measures OUR serving side:
 * the bucket, the IAM binding, the manifest, and one locale file fetched and hash-verified. It
 * cannot see any app, because an app does not report to us and must not start to — the app-side
 * half is the diagnostic print in the Integration sections above.
 *
 * THE CALL GOES THROUGH A CALLABLE, and the reason is measured: the bundles bucket sends no
 * `Access-Control-Allow-Origin`, so a `fetch` from this browser would fail while everything was
 * correct. See `functions/src/serving/callables.ts`.
 *
 * UNTIL THAT FUNCTION IS DEPLOYED, THIS SAYS SO. A callable that does not exist answers
 * `not-found`, and the one thing this component may never do is report that as a serving failure —
 * it would send somebody to check an IAM binding that is perfectly fine.
 */

import { useState } from 'react';
import { httpsCallable, type Functions } from 'firebase/functions';
import type { ServingProblem, ServingReport } from '@locapush/shared';

type State =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'done'; report: ServingReport }
  | { kind: 'not-deployed' }
  | { kind: 'failed'; message: string };

/** What one problem means, in the words of the thing somebody has to go and fix. */
function describeProblem(problem: ServingProblem): string {
  switch (problem.kind) {
    case 'no-such-bucket':
      return 'The bundles bucket is not readable by an anonymous client — it answered NoSuchBucket. Either the name is wrong, or the bucket exists and nobody outside the project may see it. docs/SELF-HOSTING.md, step 1, has the commands that create it and open it for reading.';
    case 'forbidden':
      return `The bucket exists but refuses an anonymous read (HTTP ${String(problem.status)}). The allUsers → roles/storage.legacyObjectReader binding is missing: public read on this URL shape comes from IAM, not from storage.rules.`;
    case 'unexpected-status':
      return `${problem.url} answered HTTP ${String(problem.status)}${problem.code === undefined ? '' : ` ${problem.code}`}.`;
    case 'bad-manifest':
      return `The manifest is not usable: ${problem.detail}. A client would refuse it rather than apply it.`;
    case 'missing-locale-file':
      return `The manifest names ${problem.path}, but that file answers HTTP ${String(problem.status)}. Every locale falling back to it gets nothing.`;
    case 'hash-mismatch':
      return `${problem.path} does not match its manifest hash (got ${problem.actual}, manifest says ${problem.expected}). A client REJECTS the whole update on this, so no device would apply this publish.`;
    case 'unreadable-locale-file':
      return `${problem.path} fetched and hash-verified but could not be read: ${problem.detail}.`;
  }
}

export function ConnectionTest({
  functions,
  projectId,
}: {
  functions: Functions;
  projectId: string;
}) {
  const [state, setState] = useState<State>({ kind: 'idle' });

  const run = () => {
    setState({ kind: 'running' });
    const call = httpsCallable<{ projectId: string }, ServingReport>(functions, 'checkServing');
    call({ projectId })
      .then((result) => {
        setState({ kind: 'done', report: result.data });
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string }).code ?? '';
        // `functions/not-found` is the callable being absent, not the bundle being absent.
        if (code.endsWith('not-found') || code.endsWith('internal')) {
          setState({ kind: 'not-deployed' });
          return;
        }
        setState({
          kind: 'failed',
          message: (error as { message?: string }).message ?? String(error),
        });
      });
  };

  return (
    <div className="border-border-hairline mt-4 border-t pt-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold">Connection test</div>
          <p className="text-muted-foreground mt-0.5 text-[11.5px] leading-relaxed">
            Fetches this project&rsquo;s manifest from the public bundle URL with no credentials,
            the way a shipped app does, and hash-verifies one locale file.{' '}
            <strong className="font-semibold">It tests our serving side, not your app.</strong> An
            app does not report to us — to see which bundle a device is on, print the diagnostic
            from the Integration section above.
          </p>
        </div>
        <button
          type="button"
          onClick={run}
          disabled={state.kind === 'running'}
          className="border-input shrink-0 cursor-pointer rounded-md border bg-white px-3 py-1 text-[11.5px] font-semibold text-[#3e3e45] disabled:opacity-60"
        >
          {state.kind === 'running' ? 'Checking…' : 'Test connection'}
        </button>
      </div>

      {state.kind === 'not-deployed' ? (
        <p role="status" className="text-muted-foreground mt-2 text-[11.5px] leading-relaxed">
          The <code className="font-mono text-[11px]">checkServing</code> function is not deployed
          yet, so nothing was measured. This is not a serving failure — run{' '}
          <code className="font-mono text-[11px]">
            TMS_PROJECT_ID={projectId} pnpm check:bundles
          </code>{' '}
          from the repo, which asks the same question from a terminal and needs no deploy.
        </p>
      ) : null}

      {state.kind === 'failed' ? (
        <p role="alert" className="text-destructive mt-2 text-[11.5px]">
          The check could not run: {state.message}
        </p>
      ) : null}

      {state.kind === 'done' ? <Report report={state.report} /> : null}
    </div>
  );
}

function Report({ report }: { report: ServingReport }) {
  return (
    <div role="status" className="mt-2 flex flex-col gap-1 text-[11.5px] leading-relaxed">
      {/* The control first. When it is broken, nothing below it can be read — a wrong bucket and an
          unpublished project are the same HTTP 404, and only the error code tells them apart. */}
      {report.controlOk ? null : (
        <p className="text-destructive">
          The check cannot tell a wrong bucket from an unpublished project right now: a bucket name
          that cannot exist did not answer NoSuchBucket. Everything below is unreadable.
        </p>
      )}

      {report.state === 'not-published' ? (
        <p className="text-muted-foreground">
          Nothing published for this project yet — and the address is right: the bucket answered
          NoSuchKey rather than NoSuchBucket, which only a reachable, world-readable bucket does.
        </p>
      ) : null}

      {report.state === 'published' ? (
        <>
          <p className="text-[#3f7a52]">
            Serving: v{report.version} · {report.localeCount} locales ·{' '}
            {(report.totalBytes ?? 0).toLocaleString('en-US')} bytes · published{' '}
            {report.publishedAt ?? 'at an unrecorded time'}
          </p>
          {report.verified === undefined ? null : (
            <p className="text-[#3f7a52]">
              {report.verified.path} fetched, parsed and hash-verified ({report.verified.hash}) ·{' '}
              {report.verified.stringCount} strings · {report.verified.wireBytes} bytes on the wire
            </p>
          )}
        </>
      ) : null}

      {report.problems.map((problem, index) => (
        <p key={index} className="text-destructive">
          {describeProblem(problem)}
        </p>
      ))}

      <p className="text-faint">{report.manifestUrl}</p>
    </div>
  );
}
