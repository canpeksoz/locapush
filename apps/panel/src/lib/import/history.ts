/**
 * Import history (item 5a): what one committed import changed, sent to the `recordImport`
 * callable, and the project's recent entries read back for the Import & Export page.
 *
 * THE SERVER WRITES THE ENTRY. An import is committed by the browser (`commit.ts`), but
 * `projects/{p}/imports` is read-only in the rules: `recordImport` stamps who and when, checks
 * the caller's workspace role, and writes the matching activity entry in the same call. The
 * browser contributes only what the server cannot know -- the file's name and format, and the
 * counts the commit measured -- built here from the plan and the commit's own report.
 */

import { collection, getDocs, type Firestore } from 'firebase/firestore';
import { httpsCallable, type Functions } from 'firebase/functions';
import { isImportFileFormat, type ImportFileFormat } from '@locapush/shared';
import type { ImportPlan } from '@/lib/import/diff';
import type { ImportCommitResult } from '@/lib/import/commit';

export const RECORD_IMPORT_CALLABLE = 'recordImport';

/** The file an import came from, as the reader loaded it. */
export interface ImportFileInfo {
  fileName: string;
  format: ImportFileFormat;
}

/** The request `recordImport` takes. */
export interface ImportHistoryInput {
  projectId: string;
  fileName: string;
  format: ImportFileFormat;
  /** Keys this import created. */
  added: number;
  /** Existing keys this import changed. */
  updated: number;
  /** Existing keys the file named and the import left as they were. */
  unchanged: number;
  /** Languages written, in file order, over the keys that actually landed. */
  locales: string[];
  complete: boolean;
}

/** Row skips that do not name an existing key: neither counts as "unchanged". */
const NOT_A_PROJECT_KEY = new Set(['invalid_key_name', 'new_key_blank_source']);

/**
 * The history entry for a commit. Counts are KEYS, never cells: `added` and `updated` are what the
 * commit reports as landed; `unchanged` is every existing key the file named that the plan did not
 * write; `locales` are the languages of the rows written for keys that landed (a conflict, a failed
 * chunk and the chunks after it wrote nothing).
 */
export function importHistoryInput(
  projectId: string,
  file: ImportFileInfo,
  plan: ImportPlan,
  result: ImportCommitResult,
): ImportHistoryInput {
  const planned = new Set(plan.writes.map((write) => write.keyName));
  const notLanded = new Set([
    ...result.conflicts.map((conflict) => conflict.keyName),
    ...(result.failure?.keyNames ?? []),
    ...result.notAttempted,
  ]);

  const unchanged = new Set<string>();
  const locales: string[] = [];
  for (const row of plan.rows) {
    if (row.type === 'skipped') {
      if (row.skipReason !== undefined && NOT_A_PROJECT_KEY.has(row.skipReason)) continue;
      if (!planned.has(row.keyName)) unchanged.add(row.keyName);
      continue;
    }
    if (notLanded.has(row.keyName)) continue;
    if (!locales.includes(row.locale)) locales.push(row.locale);
  }

  return {
    projectId,
    fileName: file.fileName,
    format: file.format,
    added: result.created,
    updated: result.updated,
    unchanged: unchanged.size,
    locales,
    complete: result.complete,
  };
}

/** Send one entry. Rejects with the callable's error; the caller decides what that means. */
export async function recordImportHistory(
  functions: Functions,
  input: ImportHistoryInput,
): Promise<void> {
  const call = httpsCallable<ImportHistoryInput, unknown>(functions, RECORD_IMPORT_CALLABLE);
  await call(input);
}

/** One row of "Recent imports". */
export interface ImportHistoryItem {
  id: string;
  by: string;
  /** The short name the server stored; empty when the member had no address on file. */
  byName: string;
  at: Date | null;
  fileName: string;
  format: ImportFileFormat | null;
  added: number;
  updated: number;
  unchanged: number;
  locales: string[];
  complete: boolean;
}

export function importHistoryQueryKey(projectId: string): readonly unknown[] {
  return ['import-history', projectId];
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * The newest `max` imports of a project. An unfiltered read sorted in memory, like
 * `fetchActivity`: no index to deploy, and a project imports a file a week, not a thousand.
 */
export async function fetchImportHistory(
  db: Firestore,
  projectId: string,
  max = 5,
): Promise<ImportHistoryItem[]> {
  const snapshot = await getDocs(collection(db, 'projects', projectId, 'imports'));
  const items = snapshot.docs.map((entry): ImportHistoryItem => {
    const data = entry.data();
    const seconds: unknown = (data.at as { seconds?: unknown } | undefined)?.seconds;
    const locales: unknown = data.locales;
    return {
      id: entry.id,
      by: typeof data.by === 'string' ? data.by : '',
      byName: typeof data.byName === 'string' ? data.byName : '',
      at: typeof seconds === 'number' ? new Date(seconds * 1000) : null,
      fileName: typeof data.fileName === 'string' ? data.fileName : '',
      format: isImportFileFormat(data.format) ? data.format : null,
      added: count(data.added),
      updated: count(data.updated),
      unchanged: count(data.unchanged),
      locales: Array.isArray(locales)
        ? locales.filter((code): code is string => typeof code === 'string')
        : [],
      complete: data.complete !== false,
    };
  });
  return items.sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0)).slice(0, max);
}
