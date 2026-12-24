import { useState, type DragEvent } from 'react';
import type { LocaleEvidence } from '@/lib/import/detect-locale';
import {
  ACCEPTED_EXTENSIONS,
  columnCount,
  dataRowCount,
  formatFileSize,
  type LoadedImportFile,
} from '@/routes/import/read-file';
import { cn } from '@/lib/utils';

/** Artboard `2e`'s format word: the extension, upper case. */
const FORMAT_LABEL: Record<LoadedImportFile['format'], string> = {
  json: 'JSON',
  arb: 'ARB',
  csv: 'CSV',
  xlsx: 'XLSX',
  xliff: 'XLIFF',
};

/**
 * How the locale of a single-locale file was decided, said out loud.
 *
 * `detect-locale.ts` reports its evidence precisely so this can be shown rather
 * than only the answer: a translator who uploaded `app_en.arb` meaning to upload
 * Turkish can only catch that if the panel says which of the two it read.
 */
const EVIDENCE_LABEL: Record<Exclude<LocaleEvidence, 'none'>, string> = {
  'arb-header': "the file's @@locale header",
  'file-name': 'the file name',
  'column-header': 'the column header',
};

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * The dashed panel at the top of the Import screen: drop a file, or say what
 * was read.
 *
 * The `<input type="file">` is the real control and the whole panel is its
 * label, so the keyboard and a screen reader get the browser's own file picker
 * rather than a `div` with a click handler. Drag and drop is added on top of
 * that, not instead of it.
 */
export function DropZone({
  file,
  headerNote,
  busy,
  error,
  onFile,
}: {
  file: LoadedImportFile | null;
  /**
   * What the header row turned out to be, decided by the proposed mapping —
   * `headers are not locale codes — map them below` in the artboard.
   */
  headerNote: string | null;
  busy: boolean;
  error: string | null;
  onFile: (file: File) => void;
}) {
  const [over, setOver] = useState(false);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    const dropped = event.dataTransfer.files.item(0);
    if (dropped !== null) onFile(dropped);
  };

  return (
    <>
      <div
        onDragOver={(event) => {
          // Without preventDefault the browser navigates to the file instead of
          // handing it over, which loses the whole page.
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => {
          setOver(false);
        }}
        onDrop={onDrop}
        className={cn(
          'mb-5 flex items-center gap-3 rounded-xl border-[1.5px] border-dashed px-[18px] py-3.5',
          over ? 'border-primary bg-primary-tint' : 'border-[#c9cde6] bg-[#fbfbfd]',
        )}
      >
        <span
          aria-hidden="true"
          className="bg-primary-tint text-primary flex size-[34px] shrink-0 items-center justify-center rounded-lg text-[15px]"
        >
          ⇪
        </span>

        <div className="min-w-0 flex-1">
          {file === null ? (
            <>
              <div className="text-[12.5px] font-medium">
                {busy ? 'Reading the file…' : 'Drop a file here, or choose one.'}
              </div>
              <div className="text-muted-foreground mt-0.5 text-[11.5px]">
                JSON, ARB, CSV, XLSX or XLIFF. Nothing is read until you pick a file, and nothing is
                written until you confirm.
              </div>
            </>
          ) : (
            <>
              <div className="truncate font-mono text-[12.5px] font-medium">
                {file.fileName}{' '}
                <span className="text-placeholder">· {formatFileSize(file.size)}</span>
              </div>
              <div className="text-muted-foreground mt-0.5 text-[11.5px]">
                Detected format:{' '}
                <b className="text-platform-badge-foreground font-semibold">
                  {FORMAT_LABEL[file.format]}
                </b>{' '}
                · {plural(columnCount(file.grid), 'column', 'columns')} ·{' '}
                {plural(dataRowCount(file.grid), 'row', 'rows')}
                {file.detected === null ? null : (
                  <>
                    {' · '}
                    {file.detected.locale === null || file.detected.evidence === 'none'
                      ? 'the locale of this file could not be read from it — choose it below'
                      : `locale ${file.detected.locale}, from ${EVIDENCE_LABEL[file.detected.evidence]}`}
                  </>
                )}
                {headerNote === null ? null : ` · ${headerNote}`}
              </div>
            </>
          )}
        </div>

        <label className="shrink-0">
          <input
            type="file"
            accept={ACCEPTED_EXTENSIONS}
            className="sr-only"
            onChange={(event) => {
              const picked = event.target.files?.item(0) ?? null;
              // Cleared so choosing the SAME file twice fires `change` again —
              // a re-read after a failed import is the obvious second thing to
              // try, and without this the input is silently inert.
              event.target.value = '';
              if (picked !== null) onFile(picked);
            }}
          />
          <span className="text-muted-foreground hover:text-foreground cursor-pointer text-[12px] underline underline-offset-2">
            {file === null ? 'Choose a file' : 'Choose a different file'}
          </span>
        </label>
      </div>

      {error === null ? null : (
        <p
          role="alert"
          className="text-destructive bg-destructive-tint border-destructive-border mb-5 rounded-lg border px-3 py-2 text-[12px]"
        >
          {error}
        </p>
      )}
    </>
  );
}
