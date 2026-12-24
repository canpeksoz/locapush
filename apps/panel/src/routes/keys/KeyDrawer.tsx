import { useEffect, useMemo, useState } from 'react';
import {
  extractPlaceholders,
  resolveLocale,
  hasUneditableIcuSyntax,
  type KeyType,
  type Placeholder,
  type PlaceholderType,
} from '@locapush/shared';
import { Pill } from '@/components/ui/pill';
import { StatusChip } from '@/components/ui/status-chip';
import { KeyHistory } from '@/routes/keys/KeyHistory';
import { PluralEditor } from '@/routes/keys/PluralEditor';
import { db } from '@/lib/firebase';
import { useKeyDetailsSave, useKeyHistory, useKeyMarkReviewed, type KeyRecord } from '@/lib/keys';
import { cn } from '@/lib/utils';

const PLACEHOLDER_TYPES: readonly PlaceholderType[] = ['string', 'int', 'double'];

function languageName(locale: string): string {
  return resolveLocale(locale)?.englishName ?? locale;
}

/**
 * The 420px key drawer of `1c`, pinned to the right of the grid.
 *
 * Its sections are the artboard's, in the artboard's order. Two things it
 * deliberately does not have: a text editor for the source or a target string —
 * that is the grid's inline editor, and a second one would be a second place the
 * same rule could be got wrong — and a picker over all 55 locales. The drawer
 * shows one of the locales whose column is on screen, because everything else on
 * this screen is scoped to exactly those.
 *
 * The parent mounts this with `key={record.id}`, so opening another key remounts
 * it and no draft survives into a key it was not typed for.
 */
export function KeyDrawer({
  record,
  projectId,
  sourceLocale,
  targets,
  uid,
  locale,
  onLocaleChange,
  blockEscape = false,
  onClose,
  onRequestDelete,
}: {
  record: KeyRecord;
  projectId: string;
  sourceLocale: string;
  /** The visible target locales; the drawer's locale is one of these. */
  targets: readonly string[];
  uid: string;
  locale: string;
  onLocaleChange: (locale: string) => void;
  /** True while a modal is up: Escape belongs to the dialog, not to the drawer. */
  blockEscape?: boolean;
  onClose: () => void;
  onRequestDelete: (record: KeyRecord) => void;
}) {
  const [description, setDescription] = useState(record.description);
  const [tags, setTags] = useState<string[]>(record.tags);
  const [type, setType] = useState<KeyType>(record.type);
  const [placeholders, setPlaceholders] = useState<Placeholder[]>(record.placeholders);
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  const [placeholderDraft, setPlaceholderDraft] = useState<Placeholder | null>(null);
  /** Plural drafts per locale, so switching locale does not discard the other one. */
  const [pluralDrafts, setPluralDrafts] = useState<Record<string, string>>({});

  const history = useKeyHistory(db, projectId, record.id);
  const save = useKeyDetailsSave(db, { projectId, uid });
  const markReviewed = useKeyMarkReviewed(db, { projectId, sourceLocale, locales: targets, uid });

  // Escape closes the drawer, unless one of the two inline drafts is open — that
  // is the nearer thing to abandon.
  useEffect(() => {
    if (blockEscape) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (tagDraft !== null) {
        setTagDraft(null);
        return;
      }
      if (placeholderDraft !== null) {
        setPlaceholderDraft(null);
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [blockEscape, onClose, placeholderDraft, tagDraft]);

  /**
   * The placeholders shown are the stored ones plus any the source string
   * interpolates: a `{count}` in the text is a placeholder whether or not anybody
   * has typed it into the list, and `extractPlaceholders` is what knows that.
   */
  const shownPlaceholders = useMemo(() => {
    const byName = new Map(placeholders.map((entry) => [entry.name, entry]));
    for (const name of extractPlaceholders(record.translations[sourceLocale] ?? '')) {
      if (!byName.has(name)) byName.set(name, { name, type: 'string' });
    }
    return [...byName.values()];
  }, [placeholders, record.translations, sourceLocale]);

  const storedPlural = record.translations[locale] ?? '';
  const pluralValue = pluralDrafts[locale] ?? storedPlural;
  const pluralChanged = pluralValue !== storedPlural;

  const onSave = () => {
    save.mutate({
      keyId: record.id,
      state: record,
      current: {
        description: record.description,
        tags: record.tags,
        type: record.type,
        placeholders: record.placeholders,
      },
      description,
      tags,
      type,
      placeholders,
      ...(type === 'plural' && pluralChanged ? { translation: { locale, text: pluralValue } } : {}),
    });
  };

  return (
    <aside
      aria-label={`Key ${record.name}`}
      className="bg-card border-input absolute inset-y-0 right-0 z-30 flex w-[420px] max-w-full flex-col overflow-hidden border-l shadow-[-8px_0_24px_rgba(24,24,27,.08)]"
    >
      <header className="border-border-hairline flex items-start gap-2.5 border-b px-[18px] py-3.5">
        <div className="min-w-0 flex-1">
          <h2 className="font-mono text-[13.5px] font-semibold break-all">{record.name}</h2>
          <div className="mt-[7px] flex flex-wrap items-center gap-1.5">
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
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  const tag = tagDraft.trim();
                  if (tag !== '') setTags((current) => [...new Set([...current, tag])]);
                  setTagDraft(null);
                }}
                className="border-input focus-visible:border-primary w-24 rounded-full border px-2 py-px text-[10px] outline-none"
              />
            )}
          </div>
        </div>
        <button
          type="button"
          aria-label="Close key details"
          onClick={onClose}
          className="text-placeholder hover:text-foreground cursor-pointer text-[15px] leading-none"
        >
          ✕
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-auto px-[18px] py-4">
        <section>
          <h3 className="text-subtle-foreground mb-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase">
            Description
          </h3>
          <input
            type="text"
            value={description}
            aria-label="Description"
            placeholder="Where is this shown?"
            onChange={(event) => {
              setDescription(event.target.value);
            }}
            className="border-border bg-muted focus-visible:border-primary w-full rounded-md border px-2.5 py-[7px] text-[12.5px] outline-none"
          />
        </section>

        <section>
          <h3 className="text-subtle-foreground mb-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase">
            Type
          </h3>
          <div
            role="group"
            aria-label="Key type"
            className="border-input inline-flex overflow-hidden rounded-md border"
          >
            {(['text', 'plural'] satisfies KeyType[]).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={type === option}
                onClick={() => {
                  setType(option);
                }}
                className={cn(
                  'cursor-pointer px-3.5 py-[5px] text-xs',
                  type === option
                    ? 'bg-primary text-primary-foreground font-semibold'
                    : 'text-subtle-foreground font-medium',
                )}
              >
                {option === 'text' ? 'Text' : 'Plural'}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h3 className="text-subtle-foreground mb-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase">
            Placeholders
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            {shownPlaceholders.map((entry) => (
              <span
                key={entry.name}
                className="border-border-rule bg-subtle rounded-[5px] border px-2 py-0.5 font-mono text-[11.5px] font-medium text-[#3e3e45]"
              >
                {`{${entry.name}}`} <span className="text-placeholder">· {entry.type}</span>
              </span>
            ))}
            {shownPlaceholders.length === 0 ? (
              <span className="text-faint text-[11.5px]">
                None — this string interpolates nothing.
              </span>
            ) : null}
            {placeholderDraft === null ? (
              <button
                type="button"
                onClick={() => {
                  setPlaceholderDraft({ name: '', type: 'string' });
                }}
                className="text-primary-ink cursor-pointer px-1 py-0.5 text-[11.5px] font-medium"
              >
                + add
              </button>
            ) : (
              <span className="flex items-center gap-1.5">
                <input
                  autoFocus
                  type="text"
                  value={placeholderDraft.name}
                  aria-label="Placeholder name"
                  placeholder="name"
                  onChange={(event) => {
                    setPlaceholderDraft({ ...placeholderDraft, name: event.target.value });
                  }}
                  className="border-input focus-visible:border-primary w-20 rounded-[5px] border px-1.5 py-0.5 font-mono text-[11.5px] outline-none"
                />
                <select
                  value={placeholderDraft.type}
                  aria-label="Placeholder type"
                  onChange={(event) => {
                    setPlaceholderDraft({
                      ...placeholderDraft,
                      type: event.target.value as PlaceholderType,
                    });
                  }}
                  className="border-input rounded-[5px] border px-1 py-0.5 text-[11.5px]"
                >
                  {PLACEHOLDER_TYPES.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const name = placeholderDraft.name.trim();
                    if (name !== '') {
                      setPlaceholders((current) => [
                        ...current.filter((entry) => entry.name !== name),
                        { name, type: placeholderDraft.type },
                      ]);
                    }
                    setPlaceholderDraft(null);
                  }}
                  className="text-primary-ink cursor-pointer text-[11.5px] font-semibold"
                >
                  Add
                </button>
              </span>
            )}
          </div>
        </section>

        <section>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <h3 className="text-subtle-foreground text-[10.5px] font-semibold tracking-[.5px] uppercase">
              Locale
            </h3>
            <StatusChip status={record.status[locale] ?? 'empty'} />
          </div>
          <div
            role="group"
            aria-label="Locale shown in this drawer"
            className="border-input inline-flex overflow-hidden rounded-md border"
          >
            {targets.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={locale === option}
                onClick={() => {
                  onLocaleChange(option);
                }}
                className={cn(
                  'border-border-rule cursor-pointer px-2.5 py-[5px] text-xs not-first:border-l',
                  locale === option
                    ? 'bg-secondary text-foreground font-semibold'
                    : 'text-subtle-foreground',
                )}
              >
                {languageName(option)}
              </button>
            ))}
          </div>
        </section>

        {/*
          The one line that stops `inferKeyType`'s narrowness from being silent (backlog, A4). A
          key whose source string announces a plural but sits outside the subset
          `parseIcuPlural` accepts is typed `text` -- correctly, because the editor genuinely
          cannot edit it -- and without this the drawer would show an ordinary text field over a
          string visibly full of ICU syntax and explain nothing. It is driven by the SOURCE
          string, not by this locale's value, because the source is what decided the type; when
          the key IS `plural` this sits above the editor's own read-only panel, which explains the
          value rather than the type.
        */}
        {hasUneditableIcuSyntax(record.translations[sourceLocale] ?? '') ? (
          <p className="text-muted-foreground text-[11.5px] leading-[1.5]">
            This string contains ICU syntax the plural editor cannot edit yet.
          </p>
        ) : null}

        {type === 'plural' ? (
          <PluralEditor
            locale={locale}
            sourceLocale={sourceLocale}
            sourceText={record.translations[sourceLocale] ?? ''}
            value={pluralValue}
            onChange={(icu) => {
              setPluralDrafts((current) => ({ ...current, [locale]: icu }));
            }}
          />
        ) : null}

        <KeyHistory
          entries={history.data ?? []}
          uid={uid}
          pending={history.isPending}
          error={history.error}
        />
      </div>

      <footer className="border-border-hairline bg-muted flex items-center gap-2 border-t px-[18px] py-3">
        <button
          type="button"
          onClick={onSave}
          disabled={save.isPending}
          className="bg-primary text-primary-foreground hover:bg-primary-hover cursor-pointer rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-50"
        >
          {save.isPending ? 'Saving…' : 'Save changes'}
        </button>
        <button
          type="button"
          onClick={() => {
            markReviewed.mutate({ keys: [record], locales: [locale] });
          }}
          disabled={markReviewed.isPending}
          className="border-input bg-card text-foreground hover:bg-accent cursor-pointer rounded-md border px-3.5 py-1.5 text-[12.5px] font-medium disabled:opacity-50"
        >
          Mark reviewed
        </button>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => {
            onRequestDelete(record);
          }}
          className="text-destructive cursor-pointer text-[12.5px] font-medium"
        >
          Delete key
        </button>
      </footer>

      {save.error === null && markReviewed.error === null ? null : (
        <p className="text-destructive bg-destructive-tint px-[18px] py-2 text-xs" role="alert">
          That did not save: {(save.error ?? markReviewed.error)?.message}
        </p>
      )}
    </aside>
  );
}
