/**
 * The locale editor's other half: the server-side pass, for a project that already has keys.
 *
 * WHY THERE ARE TWO PATHS AND NOT ONE. `setProjectLocales` in `project-settings.ts` writes the
 * project document from the browser and refuses above `keyCount: 0`, and that refusal is correct
 * rather than a limitation: with zero keys the one write IS the whole operation, so the browser path
 * is complete for the case it serves and costs no deploy. Above zero keys the operation is a pass
 * over every key — each one needs the new locale opened as an empty hole in its own maps — which is
 * all-or-nothing work a browser cannot do. That is this callable.
 *
 * The screen therefore picks by `keyCount`, and the two paths agree about everything a caller can
 * see: the same complete list in, the same derived `rtlLocales`, the same refusal to touch the
 * source locale.
 *
 * WHAT THE SERVER RETURNS THAT THE BROWSER PATH CANNOT: what actually changed. A pass over 428 key
 * documents deserves a sentence with numbers in it rather than "done".
 */

import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { httpsCallable, type Functions } from 'firebase/functions';
import { callableErrorCode, wireCount, wireRecord } from '@/lib/callables';
import { keysQueryKey } from '@/lib/keys';

/** The deployed name, from `functions/src/index.ts`. */
export const SET_LOCALES_CALLABLE = 'setProjectLocales';

export interface SetLocalesOutcome {
  locales: string[];
  added: string[];
  removed: string[];
  keysTouched: number;
  keysMarkedDirty: number;
}

/** A response that arrived over the wire, narrowed; the reasoning is in `lib/callables.ts`. */
function readOutcome(value: unknown): SetLocalesOutcome {
  const raw = wireRecord(value);
  const list = (field: unknown): string[] =>
    Array.isArray(field) ? field.filter((entry): entry is string => typeof entry === 'string') : [];
  return {
    locales: list(raw.locales),
    added: list(raw.added),
    removed: list(raw.removed),
    keysTouched: wireCount(raw.keysTouched),
    keysMarkedDirty: wireCount(raw.keysMarkedDirty),
  };
}

/**
 * Turn a refusal into a sentence somebody can act on.
 *
 * `not-found` IS AMBIGUOUS AND SAYS SO, the same way the publish lane's is: the callable raises it
 * for a project that does not exist, and the Functions client ALSO maps a bare HTTP 404 onto it,
 * which is what a region mismatch produces. It is also what an UNDEPLOYED function looks like — and
 * that is the likeliest reading the first time somebody presses this, so it is named first.
 */
export function describeSetLocalesFailure(error: unknown): string {
  const code = callableErrorCode(error);
  const detail = error instanceof Error ? error.message : String(error);
  switch (code) {
    case 'unauthenticated':
      return 'The locale list was not changed: you are signed out. Sign in again and retry.';
    case 'permission-denied':
      return `The locale list was not changed: ${detail} Only members of this project can change it.`;
    case 'invalid-argument':
      return `The locale list was not changed: ${detail}`;
    case 'not-found':
      return 'The locale list was not changed: the server had nothing to answer with. Either this function is not deployed yet, or the panel is calling the wrong region (FUNCTIONS_REGION in lib/firebase.ts), or the project was removed while this tab was open.';
    case 'deadline-exceeded':
      // The pass writes every key, so a timeout can leave it PART DONE — and the phase order is
      // what makes that harmless. Say both halves: nothing is corrupt, and running it again finishes.
      return 'The locale list change ran out of time on the server. It is written so that a half-finished pass leaves nothing broken — the project only claims a locale once every key carries it — so reload this screen and try again.';
    default:
      return `The locale list could not be changed (${detail}). Reload this screen to see where it got to before trying again.`;
  }
}

/** What landed, in the numbers the server measured. */
export function describeSetLocalesOutcome(outcome: SetLocalesOutcome): string {
  const parts: string[] = [];
  const list = (codes: readonly string[]): string => codes.join(', ');
  if (outcome.added.length > 0) parts.push(`Added ${list(outcome.added)}`);
  if (outcome.removed.length > 0) parts.push(`removed ${list(outcome.removed)}`);
  if (parts.length === 0) return 'The locale list was already exactly this. Nothing was written.';

  const keys = `${outcome.keysTouched.toLocaleString('en-US')} ${outcome.keysTouched === 1 ? 'key' : 'keys'}`;
  const head = `${parts.join(' and ')} across ${keys}.`;
  if (outcome.keysMarkedDirty === 0) {
    // Only additions, or removals of locales that were shipping nothing. Said explicitly, because
    // "nothing to publish" after a locale change is the kind of silence that reads as a bug.
    return `${head} Nothing new to publish: an empty cell was never in the bundle.`;
  }
  return `${head} ${outcome.keysMarkedDirty.toLocaleString('en-US')} ${outcome.keysMarkedDirty === 1 ? 'key is' : 'keys are'} now unpublished, because a locale that was shipping strings has been dropped.`;
}

export function useSetProjectLocalesOnServer(
  functions: Functions,
  context: { projectId: string },
): UseMutationResult<SetLocalesOutcome, Error, readonly string[]> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (locales: readonly string[]) => {
      const call = httpsCallable<{ projectId: string; locales: string[] }, unknown>(
        functions,
        SET_LOCALES_CALLABLE,
      );
      const response = await call({ projectId: context.projectId, locales: [...locales] });
      return readOutcome(response.data);
    },
    onSettled: () => {
      // BOTH, and the keys matter as much as the project: this pass rewrites every key's
      // translations and status maps, so a grid still holding the old ones would render a locale
      // column that no longer exists — or miss one that now does.
      void queryClient.invalidateQueries({ queryKey: ['project', context.projectId] });
      void queryClient.invalidateQueries({ queryKey: keysQueryKey(context.projectId) });
    },
  });
}
