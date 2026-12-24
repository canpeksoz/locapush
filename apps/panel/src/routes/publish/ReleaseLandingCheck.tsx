/**
 * The answer to "did it land?", asked automatically the moment a release fails.
 *
 * IT RUNS WITHOUT BEING PRESSED, and that is the point. A button here would leave the user holding
 * the same question they were holding before, one click further away. The failure is the trigger.
 *
 * The verdict logic is in `landing-check.ts` with the reasoning; this file is the call and the
 * rendering. When the verdict says the release DID land, the screen's caches are invalidated —
 * `publishedVersion`, the key flags and the release history are all stale in that case, and a
 * screen that printed "it landed" while still showing the old version would be arguing with
 * itself.
 */

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { httpsCallable, type Functions } from 'firebase/functions';
import type { ServingReport } from '@locapush/shared';
import { keysQueryKey } from '@/lib/keys';
import { releasesQueryKey } from '@/routes/publish/releases';
import { describeLanding, verifyLanding, type LandingVerdict } from './landing-check';

export const SERVING_CALLABLE = 'checkServing';

type State = { kind: 'checking' } | { kind: 'done'; verdict: LandingVerdict };

export function ReleaseLandingCheck({
  functions,
  projectId,
  recordedVersion,
  /** Changes whenever a new failure arrives, so a second failure re-runs the check. */
  attempt,
}: {
  functions: Functions;
  projectId: string;
  recordedVersion: number;
  attempt: number;
}) {
  const client = useQueryClient();
  const [state, setState] = useState<State>({ kind: 'checking' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'checking' });
    const call = httpsCallable<{ projectId: string }, ServingReport>(functions, SERVING_CALLABLE);
    call({ projectId })
      .then((result) => {
        if (!live) return;
        setState({
          kind: 'done',
          verdict: verifyLanding({ recordedVersion, report: result.data }),
        });
      })
      .catch((error: unknown) => {
        if (!live) return;
        const message = (error as { message?: string }).message ?? String(error);
        setState({
          kind: 'done',
          verdict: verifyLanding({
            recordedVersion,
            report: undefined,
            callFailure: `the serving check itself failed (${message})`,
          }),
        });
      });
    return () => {
      live = false;
    };
  }, [functions, projectId, recordedVersion, attempt]);

  useEffect(() => {
    if (state.kind === 'done' && state.verdict.kind === 'landed-unrecorded') {
      void client.invalidateQueries({ queryKey: keysQueryKey(projectId) });
      void client.invalidateQueries({ queryKey: ['project', projectId] });
      void client.invalidateQueries({ queryKey: ['unpublished-count', projectId] });
      void client.invalidateQueries({ queryKey: releasesQueryKey(projectId) });
    }
  }, [state, client, projectId]);

  if (state.kind === 'checking') {
    return (
      <span className="block">
        Asking the bundle URL whether it landed, the way a shipped app would…
      </span>
    );
  }
  return <span className="block">{describeLanding(state.verdict)}</span>;
}
