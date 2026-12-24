import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { DeletionSummary } from '@/lib/keys';

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/**
 * The delete confirm of `2c`, with the design's real numbers.
 *
 * Every number in the sentence is counted off the selection by `deletionSummary`
 * — including the reviewed count, which is the whole point of the sentence: it is
 * how somebody about to delete three keys learns that two human-reviewed
 * translations go with them. A rounded or approximate number here would make the
 * warning worthless.
 *
 * The reassurance underneath is not filler either. Deleting a key does not touch
 * a published bundle, so the apps in the field are unaffected until the next
 * publish, and saying so is what makes this dialog safe to answer.
 */
export function DeleteKeysDialog({
  open,
  summary,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  summary: DeletionSummary;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const keys = plural(summary.keys, 'key', 'keys');

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent className="w-[420px]" aria-describedby="delete-keys-description">
        <DialogHeader>
          <DialogTitle>Delete {keys}?</DialogTitle>
        </DialogHeader>
        <DialogBody className="gap-3">
          <DialogDescription id="delete-keys-description" className="text-[12.5px]">
            This removes <b className="font-semibold">{keys}</b> and{' '}
            <b className="font-semibold">
              {plural(summary.translations, 'translation', 'translations')} across{' '}
              {plural(summary.locales, 'locale', 'locales')}
            </b>
            {summary.reviewed === 0
              ? '. '
              : `, including ${plural(summary.reviewed, 'reviewed translation', 'reviewed translations')}. `}
            It can&rsquo;t be undone.
          </DialogDescription>
          <p className="text-faint bg-muted border-border-hairline rounded-md border px-2.5 py-2 text-xs">
            Published releases are unaffected until you publish again.
          </p>
        </DialogBody>
        <DialogFooter>
          <div className="flex-1" />
          <button
            type="button"
            onClick={onCancel}
            className="border-input bg-card text-foreground hover:bg-accent cursor-pointer rounded-md border px-3.5 py-1.5 text-[12.5px] font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="bg-destructive cursor-pointer rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-50"
          >
            {pending ? 'Deleting…' : `Delete ${keys}`}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
