import { BulkTranslateFlow } from './translate';

export interface TranslateEntryProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The keys to translate: the bulk bar's selection, `Translate N missing`, or one cell's key. */
  keyIds: readonly string[];
  /** The target columns on screen: the modal's "Shown now". */
  locales: readonly string[];
}

/**
 * The M4 bulk translate flow (lane E), behind the props Keys has always passed. The modal and the
 * progress dialog are v2 `Dialog`s; the result bar is mounted once by `KeysPage`.
 */
export function TranslateEntry({ open, onOpenChange, keyIds, locales }: TranslateEntryProps) {
  return (
    <BulkTranslateFlow open={open} onOpenChange={onOpenChange} keyIds={keyIds} locales={locales} />
  );
}
