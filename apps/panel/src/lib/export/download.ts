/**
 * Naming a download, and handing it to the browser.
 *
 * A file called `export.xlsx` in a translator's Downloads folder next to four
 * others is worthless, so the name carries the project and the date:
 * `loop-habit-tracker-translations-2026-09-10.xlsx`.
 */

import { formatInfo, type ExportFormat } from './formats';

/**
 * A project name as a file-name segment.
 *
 * `Loop — Habit Tracker` becomes `loop-habit-tracker`. Everything that is not
 * an ASCII letter or digit becomes a hyphen, because this string ends up in a
 * file name on Windows, macOS and Linux, in a zip entry, and in an email
 * attachment; an em dash or a colon survives none of that reliably.
 */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  // A project named only in a non-Latin script slugs to nothing; the date and
  // the word still make a usable name.
  return slug === '' ? 'project' : slug;
}

/**
 * The local calendar date, `YYYY-MM-DD`.
 *
 * Local, not UTC: the date in the file name is the date the person clicking
 * Export sees on their own calendar, and a UTC date would be yesterday's for
 * anyone west of Greenwich in the evening.
 */
export function isoDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * `loop-habit-tracker-translations-2026-09-10.xlsx`.
 *
 * JSON and ARB both deliver a `.zip`, so those two carry the format in the name
 * as well — otherwise the two downloads are indistinguishable in a folder.
 */
export function exportFileName(
  projectName: string,
  format: ExportFormat,
  date: Date = new Date(),
): string {
  const { extension } = formatInfo(format);
  const kind = extension === 'zip' ? `${format}-translations` : 'translations';
  return `${slugify(projectName)}-${kind}-${isoDate(date)}.${extension}`;
}

/** `loop-habit-tracker-translation-template-2026-09-10.csv`. */
export function templateFileName(
  projectName: string,
  format: ExportFormat,
  date: Date = new Date(),
): string {
  const { extension } = formatInfo(format);
  const kind = extension === 'zip' ? `${format}-translation-template` : 'translation-template';
  return `${slugify(projectName)}-${kind}-${isoDate(date)}.${extension}`;
}

/**
 * Save a Blob under a name.
 *
 * An anchor with `download` rather than `window.open`: a popup blocker stops
 * the latter, and a blob URL opened in a tab shows a binary file instead of
 * saving it. The URL is revoked on the next task, not immediately — Safari
 * cancels a download whose object URL is revoked in the same task as the click.
 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
