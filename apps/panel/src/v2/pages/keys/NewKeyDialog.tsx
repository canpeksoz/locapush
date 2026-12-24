import { useState, type FormEvent } from 'react';
import type { NewKeyDraft } from '@/routes/keys/NewKeyRow';
import { validateNewKeyDraft } from '@/routes/keys/new-key';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Textarea,
} from '@/ui';
import { cn } from '@/lib/utils';
import { FULL_SCREEN, languageName } from './shared';

/**
 * New key, opened by the `New key` button or `N`. The old grid's new-key row could not survive a
 * five-column table, so the redesign asks in a dialog; the rules are the row's own
 * (`routes/keys/new-key.ts`), and the write and the create-time translation request are the
 * page's, exactly as the old screen does them. Enter creates (Shift+Enter is a newline in the
 * text), Esc cancels. On a phone (item 7) the same form fills the screen (`fullScreen`).
 */
export function NewKeyDialog({
  open,
  onOpenChange,
  sourceLocale,
  existingNames,
  pending,
  writeError,
  onCreate,
  fullScreen = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceLocale: string;
  existingNames: ReadonlySet<string>;
  pending: boolean;
  writeError: Error | null;
  onCreate: (draft: NewKeyDraft) => void;
  /** Item 7: a full screen sheet instead of a centred dialog (the phone layout). */
  fullScreen?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <NewKeyForm
          fullScreen={fullScreen}
          sourceLocale={sourceLocale}
          existingNames={existingNames}
          pending={pending}
          writeError={writeError}
          onCreate={onCreate}
          onCancel={() => {
            onOpenChange(false);
          }}
        />
      ) : null}
    </Dialog>
  );
}

function NewKeyForm({
  sourceLocale,
  existingNames,
  pending,
  writeError,
  onCreate,
  onCancel,
  fullScreen,
}: {
  fullScreen: boolean;
  sourceLocale: string;
  existingNames: ReadonlySet<string>;
  pending: boolean;
  writeError: Error | null;
  onCreate: (draft: NewKeyDraft) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [sourceText, setSourceText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const sourceName = languageName(sourceLocale);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const reason = validateNewKeyDraft({ name, sourceText, existingNames, sourceName });
    setProblem(reason);
    if (reason !== null) return;
    onCreate({ name: name.trim(), description: description.trim(), tags: [], sourceText });
  };

  const message = problem ?? writeError?.message ?? null;

  return (
    <DialogContent
      className={cn('w-[480px]', fullScreen && FULL_SCREEN)}
      data-layout={fullScreen ? 'full-screen' : 'dialog'}
      showClose
    >
      <form className={cn('flex flex-col gap-4', fullScreen && 'flex-1')} onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>New key</DialogTitle>
          <DialogDescription>
            Other languages are auto translated after you create it.
          </DialogDescription>
        </DialogHeader>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Key</span>
          <Input
            autoFocus
            value={name}
            placeholder="app.home.new_key"
            className="font-mono"
            aria-invalid={problem !== null && problem !== '' ? true : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(null);
            }}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">{sourceName} text</span>
          <Textarea
            value={sourceText}
            rows={3}
            onChange={(event) => {
              setSourceText(event.target.value);
              setProblem(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) submit(event);
            }}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Description</span>
          <Input
            value={description}
            placeholder="Where is this shown?"
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
        {message === null ? null : (
          <p role="alert" className="text-destructive text-[12px]">
            {message}
          </p>
        )}
        <DialogFooter className={cn(fullScreen && 'mt-auto [&>*]:flex-1')}>
          <Button
            type="button"
            variant="secondary"
            size={fullScreen ? 'lg' : 'md'}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size={fullScreen ? 'lg' : 'md'}
            disabled={pending}
          >
            Create key
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
