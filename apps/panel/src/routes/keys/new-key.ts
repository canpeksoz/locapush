import { isValidKeyName } from '@locapush/shared';

/**
 * The new-key rules, shared by the old new-key row and the redesigned new-key dialog (M3).
 *
 * Extracted from `NewKeyRow.tsx` unchanged, so both editors refuse the same names with the same
 * words: a second copy of "what is a valid key" is how two screens start disagreeing about it.
 */

/** The rule `isValidKeyName` enforces, said in words, for when it refuses a name. */
export const KEY_NAME_RULE =
  'Key names are dotted lowercase paths: each segment is letters, digits or underscores, with no leading, trailing or doubled separator.';

export interface NewKeyDraftCheck {
  name: string;
  sourceText: string;
  /** Every key name the project already holds, so a clash is caught before a write. */
  existingNames: ReadonlySet<string>;
  /** The source language's English name, for the message. */
  sourceName: string;
}

/** The reason this draft cannot be written, or null. */
export function validateNewKeyDraft(draft: NewKeyDraftCheck): string | null {
  const trimmed = draft.name.trim();
  if (trimmed === '') return 'A key needs a name.';
  if (!isValidKeyName(trimmed)) return KEY_NAME_RULE;
  if (draft.existingNames.has(trimmed)) {
    return `${trimmed} already exists in this project. Pick another name, or edit that key instead.`;
  }
  if (draft.sourceText.trim() === '') {
    return `A new key needs its ${draft.sourceName} text — every translation is made from it.`;
  }
  return null;
}
