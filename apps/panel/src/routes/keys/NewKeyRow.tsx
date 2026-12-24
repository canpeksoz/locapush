import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { KEY_NAME_PATTERN, resolveLocale } from '@locapush/shared';
import { Pill } from '@/components/ui/pill';
import { matchNamespacePrefixes, type NamespacePrefix } from '@/routes/keys/filtering';
import { gridTemplateColumns } from '@/routes/keys/layout';
import { KEY_NAME_RULE, validateNewKeyDraft } from '@/routes/keys/new-key';
import { cn } from '@/lib/utils';

export interface NewKeyDraft {
  name: string;
  description: string;
  tags: string[];
  sourceText: string;
}

/**
 * The new-key row of `2b`: a highlighted row pinned above the grid's own rows,
 * with its own hint strip.
 *
 * It validates locally before it is allowed to write, and the duplicate check is
 * part of that: the document id is the key name, so a name that already exists
 * would land on somebody else's key. The check here runs against the keys already
 * loaded, which is why creating is refused before any network call — and
 * `writeCreateKey`'s transaction is the backstop for the key created by another
 * browser in the meantime.
 */
export function NewKeyRow({
  sourceLocale,
  targets,
  namespacePrefixes,
  existingNames,
  pending,
  writeError,
  onCreate,
  onCancel,
}: {
  sourceLocale: string;
  targets: readonly string[];
  namespacePrefixes: readonly NamespacePrefix[];
  /** Every key name the project already holds, so a clash is caught before a write. */
  existingNames: ReadonlySet<string>;
  pending: boolean;
  /** A failure from the write itself, e.g. the transaction losing a race. */
  writeError: Error | null;
  onCreate: (draft: NewKeyDraft) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  /** The half-typed tag, or null when the `+ tag` button is showing instead. */
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  const [sourceText, setSourceText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const suggestions = useMemo(
    () => matchNamespacePrefixes(namespacePrefixes, name).slice(0, 6),
    [name, namespacePrefixes],
  );

  const sourceName = resolveLocale(sourceLocale)?.englishName ?? sourceLocale;

  /** The reason this draft cannot be written, or null. */
  const validate = (): string | null =>
    validateNewKeyDraft({ name, sourceText, existingNames, sourceName });

  /**
   * `tags` plus whatever is still sitting in the tag input, deduplicated.
   *
   * A HALF-TYPED TAG IS NOT THROWN AWAY. Pressing Enter in the tag field commits
   * the tag; pressing `Create key` — or Enter in any other field — would
   * otherwise discard a tag the user had typed and could still see on screen,
   * which is the kind of silent loss no message can explain afterwards. The
   * drawer does drop its draft on Save, and that is a difference on purpose: the
   * drawer's row survives the save and the tag can be retyped into it, while
   * this row is gone the moment the key is written.
   */
  const allTags = (): string[] => {
    const pending = tagDraft?.trim() ?? '';
    return pending === '' ? tags : [...new Set([...tags, pending])];
  };

  const submit = () => {
    const written = allTags();
    setTags(written);
    setTagDraft(null);
    const reason = validate();
    setProblem(reason);
    if (reason !== null) return;
    onCreate({
      name: name.trim(),
      description: description.trim(),
      tags: written,
      sourceText,
    });
  };

  const onFieldKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      // The popover is the nearer thing to dismiss; only a second Escape gives
      // up on the row, so a stray autocomplete never costs a half-typed key.
      if (popoverOpen) {
        setPopoverOpen(false);
        return;
      }
      onCancel();
    }
  };

  const message = problem ?? (writeError === null ? null : writeError.message);

  return (
    <div role="rowgroup" className="border-primary-tint-strong bg-row-selected border-b">
      <div
        role="row"
        aria-label="New key"
        className="grid items-start"
        style={{ gridTemplateColumns: gridTemplateColumns(targets.length) }}
      >
        <div role="gridcell" className="flex flex-col items-start gap-1.5 pt-2.5 pl-4">
          <span className="text-primary-ink bg-primary-tint-strong rounded-[4px] px-[5px] py-px text-[10px] font-bold tracking-[.4px]">
            NEW
          </span>
          {/* A way out in the column that never scrolls away. The strip's Cancel sits at the far
              end of a grid that is wider than most windows, so on a laptop it was off screen and
              the row had no visible exit at all. */}
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel new key"
            title="Cancel (Esc)"
            className="text-placeholder hover:text-foreground hover:bg-accent cursor-pointer rounded-[4px] px-1 text-sm leading-none"
          >
            ×
          </button>
        </div>

        <div role="gridcell" className="relative px-3 py-2">
          <input
            ref={nameRef}
            // The row exists only because the user asked for it, so it opens with
            // the caret already in the field the design draws a focus ring on.
            autoFocus
            type="text"
            value={name}
            aria-label="Key name"
            placeholder="app.home.new_key"
            aria-invalid={problem === KEY_NAME_RULE ? true : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(null);
              setPopoverOpen(true);
            }}
            onFocus={() => {
              setPopoverOpen(true);
            }}
            // CLOSED ON BLUR, found 2026-11-04: it opened on the autofocus and only Escape ever
            // closed it, so it sat over the row's own Create / Cancel strip for as long as the row
            // was open. An option is chosen on mousedown with the default prevented, so moving
            // focus away is never a click on the list itself.
            onBlur={() => {
              setPopoverOpen(false);
            }}
            onKeyDown={onFieldKeyDown}
            className="border-primary bg-card text-foreground placeholder:text-placeholder w-full rounded-md border-[1.5px] px-[9px] py-[5px] font-mono text-[12.5px] font-medium shadow-[0_0_0_3px_rgba(76,91,212,0.14)] outline-none"
          />

          {popoverOpen && suggestions.length > 0 ? (
            <div className="border-border bg-popover absolute top-[calc(100%-4px)] right-3 left-3 z-20 overflow-hidden rounded-[7px] border shadow-[0_6px_20px_rgba(24,24,27,.12)]">
              <div className="text-placeholder bg-muted border-border-hairline border-b px-2.5 py-[5px] text-[10px] font-semibold tracking-[.5px] uppercase">
                Namespaces
              </div>
              <div role="listbox" aria-label="Namespaces in this project">
                {suggestions.map((entry) => (
                  <button
                    key={entry.prefix}
                    type="button"
                    role="option"
                    aria-selected={name === entry.prefix}
                    // The popover must not steal the keystroke that opened it, so
                    // the click is taken on mousedown before the input blurs.
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => {
                      setName(entry.prefix);
                      setProblem(null);
                      nameRef.current?.focus();
                    }}
                    className={cn(
                      'hover:bg-row-selected flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-xs font-medium',
                      name === entry.prefix ? 'bg-primary-tint text-foreground' : 'text-[#3e3e45]',
                    )}
                  >
                    <span className="truncate">{entry.prefix}</span>
                    <span className="text-placeholder shrink-0 font-sans text-[11px]">
                      {entry.keyCount.toLocaleString('en-US')}{' '}
                      {entry.keyCount === 1 ? 'key' : 'keys'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <input
            type="text"
            value={description}
            aria-label="Description"
            placeholder="Description — where is this shown?"
            onChange={(event) => {
              setDescription(event.target.value);
            }}
            onKeyDown={onFieldKeyDown}
            className="border-input bg-card placeholder:text-placeholder mt-1.5 w-full rounded-md border px-[9px] py-1 text-[11.5px] outline-none focus-visible:border-[#4c5bd4]"
          />

          {/* Tags, in the same place and the same shapes the grid row and the
              drawer draw them, so a tag added here is recognisably the thing the
              key will carry. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {tags.map((tag) => (
              <Pill key={tag} className="text-muted-foreground px-[7px] py-px text-[10px]">
                {tag}
                <button
                  type="button"
                  aria-label={`Remove tag ${tag}`}
                  onClick={() => {
                    setTags((current) => current.filter((entry) => entry !== tag));
                  }}
                  className="text-placeholder hover:text-foreground cursor-pointer"
                >
                  ✕
                </button>
              </Pill>
            ))}
            {tagDraft === null ? (
              <button
                type="button"
                onClick={() => {
                  setTagDraft('');
                }}
                className="text-primary-ink bg-primary-tint cursor-pointer rounded-full px-[7px] py-px text-[10px] font-semibold"
              >
                + tag
              </button>
            ) : (
              <input
                autoFocus
                type="text"
                value={tagDraft}
                aria-label="New tag"
                placeholder="tag name"
                onChange={(event) => {
                  setTagDraft(event.target.value);
                }}
                // NOT `onFieldKeyDown`, and that is the whole point of a separate
                // handler: everywhere else in this row Enter creates the key, and
                // here it has to mean "add this tag" instead. A shared handler
                // would write the key the moment somebody finished typing a tag.
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    const tag = tagDraft.trim();
                    if (tag !== '') setTags((current) => [...new Set([...current, tag])]);
                    // Emptied rather than closed: tags come in twos and threes,
                    // and reopening the field for each one is three clicks for
                    // three words.
                    setTagDraft('');
                    return;
                  }
                  if (event.key === 'Escape') {
                    // The nearer thing to dismiss, exactly as the namespace
                    // popover is: one Escape closes the tag field, and only a
                    // second gives up on the row.
                    event.preventDefault();
                    setTagDraft(null);
                  }
                }}
                className="border-input focus-visible:border-primary w-24 rounded-full border px-2 py-px text-[10px] outline-none"
              />
            )}
          </div>
        </div>

        <div role="gridcell" className="border-border-hairline border-l px-3 py-2">
          <textarea
            rows={2}
            value={sourceText}
            aria-label={`Source text in ${sourceName}`}
            placeholder={`Source text in ${sourceName}…`}
            onChange={(event) => {
              setSourceText(event.target.value);
            }}
            onKeyDown={onFieldKeyDown}
            className="border-input bg-card placeholder:text-placeholder block min-h-10 w-full resize-none rounded-md border px-[9px] py-[5px] text-[13px] leading-[1.45] outline-none focus-visible:border-[#4c5bd4]"
          />
        </div>

        {targets.map((locale, index) => (
          <div
            key={locale}
            role="gridcell"
            className="border-border-hairline text-placeholder flex items-center border-l px-3 py-2 text-xs"
          >
            {/* Machine translation is queued and drained by a scheduled worker, so
                the note says it starts, not that the cell fills in. */}
            {index === 0 ? 'Auto translation starts on create' : '—'}
          </div>
        ))}
      </div>

      {/* Presentational: a rowgroup owns rows, and neither the hint strip nor the
          validation message is one. */}
      <div role="presentation">
        <div className="border-border-rule sticky left-0 flex flex-wrap items-center gap-3 border-b px-4 py-[5px] font-mono text-[10.5px] font-medium text-[#8f96c6]">
          {/* Enter does not mean the same thing while the tag field is open, so
              the strip says what it means NOW rather than what it usually means. */}
          <span>{tagDraft === null ? '↵ create key' : '↵ add tag'}</span>
          <span>⇥ next field</span>
          <span>{tagDraft === null ? 'esc cancel' : 'esc close tag'}</span>
          <button
            type="button"
            onClick={submit}
            disabled={pending}
            className="bg-primary text-primary-foreground hover:bg-primary-hover ml-2 cursor-pointer rounded-md px-2.5 py-0.5 font-sans text-[11.5px] font-semibold disabled:opacity-50"
          >
            {pending ? 'Creating…' : 'Create key'}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="cursor-pointer font-sans text-[11.5px] font-medium text-[#7a82b8]"
          >
            Cancel
          </button>
        </div>

        {message === null ? null : (
          <p
            role="alert"
            className="text-destructive bg-destructive-tint border-border-rule border-b px-4 py-1.5 text-xs"
          >
            {message}
            {message === KEY_NAME_RULE ? (
              <code className="ml-1.5 font-mono text-[11px]">{String(KEY_NAME_PATTERN)}</code>
            ) : null}
          </p>
        )}
      </div>
    </div>
  );
}
