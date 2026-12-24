import { useState, type FormEvent } from 'react';
import type { ByoEngine, EngineKeyStatus } from '@locapush/shared';
import { Button, Input, Pill } from '@/ui';
import { describeEngineKeyError, useClearEngineKey, useSetEngineKey } from '@/v2/data/project';

/** "6 Nov 2026" — the guideline's absolute date for anything older than a week, and fine for less. */
function dateOf(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * BYO key (option B) on one engine card: set, replace or remove the project's own API key.
 *
 * Owner and Admin get the controls (the server decides: `canManage` comes from
 * `getEngineKeyStatus`, which runs the same role check `setEngineKey` does). Everyone else sees the
 * status read-only. The key is never shown back: after a save the field is cleared and only the
 * last four characters are displayed.
 */
export function EngineKeyField({
  projectId,
  engine,
  name,
  status,
  available,
  canManage,
  managedByUs = false,
}: {
  projectId: string;
  engine: ByoEngine;
  name: string;
  status: EngineKeyStatus;
  available: boolean;
  canManage: boolean;
  /** The engine already works on our account, so the field starts folded behind one button. */
  managedByUs?: boolean;
}) {
  const save = useSetEngineKey(projectId);
  const clear = useClearEngineKey(projectId);
  const [editing, setEditing] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const [draft, setDraft] = useState('');
  const busy = save.isPending || clear.isPending;
  const inputId = `${engine}-key`;
  const noteId = `${engine}-key-note`;
  const error = save.error ?? clear.error;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim() === '') return;
    save.mutate(
      { engine, key: draft },
      {
        onSuccess: () => {
          setDraft('');
          setEditing(false);
          setUnfolded(false);
        },
      },
    );
  };

  const errorLine =
    error === null ? null : (
      <p role="alert" className="text-destructive text-[11.5px]">
        {describeEngineKeyError(error, name)}
      </p>
    );

  if (status.set && !editing) {
    return (
      <div className="flex w-full flex-col gap-1 sm:w-[260px]">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <span>
            {status.suffix === null ? (
              'Your own key is connected.'
            ) : (
              <>
                Your key <span className="font-mono">••••{status.suffix}</span>
              </>
            )}
          </span>
          {status.verifiedAt === null ? (
            <Pill tone="warning">Not checked</Pill>
          ) : (
            <Pill tone="success">Verified</Pill>
          )}
        </div>
        <p id={noteId} className="text-muted-foreground text-[11.5px]">
          {status.verifiedAt === null
            ? `We couldn’t reach ${name} to check it. It is used as soon as ${name} answers.`
            : `Checked with ${name} on ${dateOf(status.verifiedAt)}.`}
        </p>
        {canManage ? (
          <div className="flex gap-1">
            <Button
              size="sm"
              disabled={busy || !available}
              aria-describedby={noteId}
              onClick={() => {
                save.reset();
                setEditing(true);
              }}
            >
              Replace key
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                clear.mutate(engine);
              }}
            >
              Remove key
            </Button>
          </div>
        ) : null}
        {errorLine}
      </div>
    );
  }

  if (managedByUs && !status.set) {
    if (!canManage || !available) return null;
    if (!unfolded) {
      return (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setUnfolded(true);
          }}
        >
          Use your own key
        </Button>
      );
    }
  }

  if (!canManage) {
    return (
      <p className="text-muted-foreground w-full text-[11.5px] sm:w-[260px]">
        Only workspace owners and admins can add a key for {name}.
      </p>
    );
  }

  return (
    <form className="flex w-full flex-col gap-1 sm:w-[260px]" onSubmit={submit}>
      <div className="flex gap-1">
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={`${name} API key`}
          placeholder="Paste your API key"
          value={draft}
          disabled={!available || busy}
          aria-describedby={noteId}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
        <Button type="submit" size="sm" disabled={!available || busy || draft.trim() === ''}>
          {status.set ? 'Save' : 'Connect'}
        </Button>
        {status.set || unfolded ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setDraft('');
              setEditing(false);
              setUnfolded(false);
              save.reset();
            }}
          >
            Cancel
          </Button>
        ) : null}
      </div>
      <p id={noteId} className="text-muted-foreground text-[11.5px]">
        {available
          ? `We check it with ${name} before saving it.`
          : 'Your own keys can’t be added yet. Ask us to turn this on for your workspace.'}
      </p>
      {errorLine}
    </form>
  );
}
