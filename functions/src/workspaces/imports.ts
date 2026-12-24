/**
 * Import history (item 5a), below the callable boundary.
 *
 * An import is committed BY THE BROWSER (`apps/panel/src/lib/import/commit.ts`): chunked batches
 * under the key rules, because a 5,000-key import cannot be one server transaction either. Once it
 * has committed, the panel calls `recordImport` with what the commit reported, and this writes:
 *
 *   1. `projects/{projectId}/imports/{id}` ({@link ImportHistoryDoc}) — the Import & Export page's
 *      "Recent imports". The rules make this collection read-only for clients, so `by`, `byName`
 *      and `at` are the server's, never the caller's.
 *   2. one `import.committed` activity entry, through the same `recordActivity` publish uses.
 *
 * WHAT THE SERVER CANNOT CHECK: the counts and the file name. It never sees the file, and
 * re-deriving the counts would mean re-running the import. They are bounded (non-negative integers,
 * a capped name, locales that belong to the project) and attributed to the caller, which is what a
 * history entry is: a statement by a named editor about what they did.
 *
 * WORKSPACE-ONLY, like the rest of the redesign's access model: the project must belong to a
 * workspace, and the caller must hold an editing role there (owner, admin, developer). A legacy
 * project membership grants nothing here.
 */

import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  isImportFileFormat,
  resolveLocale,
  type ImportFileFormat,
  type ImportHistoryDoc,
} from '@locapush/shared';
import { PublishError } from '../publish/errors';
import { actorNameFromEmail, recordActivity } from './activity';
import type { ProjectEditor } from './authorize';

export const MAX_IMPORT_FILE_NAME = 255;
/** Far above any real import (the perf fixture is 5,000 keys), low enough to refuse nonsense. */
export const MAX_IMPORT_COUNT = 1_000_000;

export interface RecordImportInput {
  fileName: unknown;
  format: unknown;
  added: unknown;
  updated: unknown;
  unchanged: unknown;
  locales: unknown;
  complete: unknown;
}

export interface RecordImportResult {
  importId: string;
}

function requireCount(name: string, value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_IMPORT_COUNT
  ) {
    throw new PublishError('invalid-argument', `${name} must be a whole number of keys.`);
  }
  return value;
}

/** The base name only: a browser sends a bare name, and a path would leak a local folder. */
function requireFileName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new PublishError('invalid-argument', 'fileName is required.');
  }
  const base = value.split(/[\\/]/).pop()?.trim() ?? '';
  if (base === '' || base.length > MAX_IMPORT_FILE_NAME) {
    throw new PublishError('invalid-argument', 'fileName must be a file name.');
  }
  return base;
}

function requireFormat(value: unknown): ImportFileFormat {
  if (!isImportFileFormat(value)) {
    throw new PublishError('invalid-argument', 'format must be json, arb, csv, xlsx or xliff.');
  }
  return value;
}

/** Every locale must be one the project carries (its source or a target); order kept, deduped. */
function requireLocales(value: unknown, projectLocales: readonly string[]): string[] {
  if (!Array.isArray(value) || value.length > projectLocales.length) {
    throw new PublishError('invalid-argument', 'locales must list the languages imported.');
  }
  const out: string[] = [];
  for (const entry of value as unknown[]) {
    const code = typeof entry === 'string' ? resolveLocale(entry)?.code : undefined;
    if (code === undefined || !projectLocales.includes(code)) {
      throw new PublishError(
        'invalid-argument',
        `${String(entry)} is not a language of this project.`,
      );
    }
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * Record one committed import for a caller {@link assertProjectEditor} admitted (the callable
 * authorizes first and parses second, like every callable here).
 */
export async function recordImport(
  deps: { db: Firestore },
  editor: ProjectEditor,
  input: RecordImportInput,
): Promise<RecordImportResult> {
  const { db } = deps;
  const { project, projectId } = editor;
  const source: unknown = project.get('sourceLocale');
  const targets: unknown = project.get('locales');
  const projectLocales = [
    ...(typeof source === 'string' ? [source] : []),
    ...(Array.isArray(targets)
      ? (targets as unknown[]).filter((code): code is string => typeof code === 'string')
      : []),
  ];

  const fileName = requireFileName(input.fileName);
  const format = requireFormat(input.format);
  const added = requireCount('added', input.added);
  const updated = requireCount('updated', input.updated);
  const unchanged = requireCount('unchanged', input.unchanged);
  const locales = requireLocales(input.locales, projectLocales);
  if (typeof input.complete !== 'boolean') {
    throw new PublishError('invalid-argument', 'complete must be true or false.');
  }

  const byName = actorNameFromEmail(editor.member.email);
  const entry: Omit<ImportHistoryDoc, 'at'> = {
    by: editor.caller.uid,
    byName,
    fileName,
    format,
    added,
    updated,
    unchanged,
    locales,
    complete: input.complete,
  };
  const ref = db.collection(`projects/${projectId}/imports`).doc();
  await ref.set({ ...entry, at: FieldValue.serverTimestamp() });

  await recordActivity(db, {
    projectId,
    actor: editor.caller.uid,
    type: 'import.committed',
    details: { importId: ref.id, fileName, format, added, updated, unchanged, locales },
  });
  return { importId: ref.id };
}
