/**
 * What to do after a save in Keys failed (Item 4 follow-up, guideline section 7: an error says what
 * happened and what to do next). The title says what happened ("That did not save"); this is the
 * second half. The raw error is not printed: a Firestore message ("Missing or insufficient
 * permissions.") is written for developers. A product-worded error from `lib/keys.ts` (a duplicate
 * key name) is already a full sentence with its fix in it, so it is passed through.
 */
import { DuplicateKeyError } from '@/lib/keys';

function errorCode(error: unknown): string | undefined {
  const code: unknown = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return undefined;
  return code.startsWith('functions/') ? code.slice('functions/'.length) : code;
}

export function saveFailureHint(error: unknown): string {
  if (error instanceof DuplicateKeyError) return `${error.message} Pick another name.`;
  switch (errorCode(error)) {
    case 'permission-denied':
      return 'Your role cannot edit these strings. Ask an admin for access.';
    case 'unauthenticated':
      return 'You are signed out. Sign in again, then retry.';
    default:
      return 'Check your connection and try again.';
  }
}
