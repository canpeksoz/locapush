import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  brokenIcuQuoting,
  buildIcuPlural,
  extractPlaceholders,
  isRtlLocale,
  parseIcuPlural,
  pluralCategories,
  validatePluralCategories,
  type PluralCategory,
} from '@locapush/shared';
import { editorKeyAction } from '@/routes/keys/cell-editor-keys';
import { cn } from '@/lib/utils';
import { Kbd } from '@/ui';
import { languageName } from './shared';

/**
 * The editors the redesigned Keys page uses, in the table cell, the key sheet, focus mode and the
 * mobile edit sheet. The keyboard contract (`↵ save · esc cancel · ⇥ next cell`) comes from
 * `routes/keys/cell-editor-keys.ts`, the module the old grid's `CellEditor` uses too, and every
 * plural rule from `@locapush/shared`: nothing here decides what a plural or a placeholder is.
 */

/** The argument a plural switches on when neither the target nor the source names one. */
const FALLBACK_ARGUMENT = 'count';

/** True when this string is (or, for an empty cell, should be) edited as a one-argument plural. */
export function isPluralCell(type: 'text' | 'plural', value: string, sourceText: string): boolean {
  if (value.trim() !== '') return parseIcuPlural(value) !== undefined;
  return type === 'plural' && parseIcuPlural(sourceText) !== undefined;
}

/* ------------------------------------------------------------------------------------------------
 * Placeholder chips
 * --------------------------------------------------------------------------------------------- */

export function PlaceholderChips({
  sourceText,
  draft,
  onInsert,
}: {
  sourceText: string;
  draft: string;
  onInsert: (token: string) => void;
}) {
  const names = useMemo(() => extractPlaceholders(sourceText), [sourceText]);
  const present = useMemo(() => new Set(extractPlaceholders(draft)), [draft]);
  if (names.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1" aria-label="Placeholders" role="group">
      {names.map((name) => {
        const missing = !present.has(name);
        return (
          <button
            key={name}
            type="button"
            // Taken on mousedown so the editor keeps focus (and its caret) while a chip is pressed.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              onInsert(`{${name}}`);
            }}
            aria-label={missing ? `Insert {${name}}, missing` : `Insert {${name}}`}
            data-missing={missing ? 'true' : undefined}
            className={cn(
              'rounded-[4px] px-1.5 py-px font-mono text-[11px] font-medium outline-none',
              'focus-visible:ring-ring/40 focus-visible:ring-2',
              missing
                ? 'bg-warning-tint text-warning-foreground'
                : 'bg-primary-tint text-primary-ink',
            )}
          >
            {`{${name}}`}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Plural fields
 * --------------------------------------------------------------------------------------------- */

/**
 * One field per CLDR category the locale uses (KeySheet draws `one` / `other` for English), read
 * and written only through `parseIcuPlural` / `buildIcuPlural`. A string outside the supported
 * subset never reaches here: callers fall back to a plain text editor so nothing is rewritten.
 */
export function PluralFields({
  locale,
  sourceText,
  value,
  onChange,
  onKeyDown,
  autoFocus = false,
  readOnly = false,
}: {
  locale: string;
  sourceText: string;
  value: string;
  onChange: (icu: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  autoFocus?: boolean;
  readOnly?: boolean;
}) {
  const allowed = useMemo(() => pluralCategories(locale), [locale]);
  const parsed = useMemo(() => parseIcuPlural(value), [value]);
  const parsedSource = useMemo(() => parseIcuPlural(sourceText), [sourceText]);
  const argumentName =
    parsed?.argumentName ??
    parsedSource?.argumentName ??
    extractPlaceholders(sourceText)[0] ??
    FALLBACK_ARGUMENT;
  const forms = parsed?.categories ?? {};
  const validation = value === '' ? null : validatePluralCategories(locale, value);
  const missing = validation === null || validation.ok ? [] : validation.missing;
  const rtl = isRtlLocale(locale);

  const write = (category: PluralCategory, text: string) => {
    const next: Partial<Record<PluralCategory, string>> = {};
    for (const key of allowed) {
      const candidate = key === category ? text : (forms[key] ?? '');
      // An empty slot is left OUT, so validation reports it missing instead of `one{}` claiming it.
      if (candidate !== '') next[key] = candidate;
    }
    onChange(Object.keys(next).length === 0 ? '' : buildIcuPlural(argumentName, next));
  };

  return (
    <div className="flex flex-col gap-1.5">
      {allowed.map((category, index) => (
        <label key={category} className="grid grid-cols-[48px_1fr] items-center gap-2">
          <span className="text-muted-foreground font-mono text-[11.5px]">{category}</span>
          <input
            type="text"
            dir={rtl ? 'rtl' : 'ltr'}
            value={forms[category] ?? ''}
            readOnly={readOnly}
            autoFocus={autoFocus && index === 0}
            aria-label={`${category} form in ${languageName(locale)}`}
            aria-invalid={missing.includes(category) ? true : undefined}
            placeholder={category === 'other' ? 'Needed for other counts' : undefined}
            onChange={(event) => {
              write(category, event.target.value);
            }}
            onKeyDown={onKeyDown}
            className={cn(
              'bg-card text-foreground rounded-control h-8 w-full border px-2.5 text-[13px] outline-none',
              'focus-visible:border-primary focus-visible:ring-ring/30 focus-visible:ring-[3px]',
              missing.includes(category) ? 'border-destructive-border' : 'border-border-strong',
              rtl && 'text-right',
            )}
          />
        </label>
      ))}
      {missing.length === 0 ? null : (
        <p role="alert" className="text-destructive text-[11.5px]">
          {languageName(locale)} needs a form for {missing.join(', ')}.
        </p>
      )}
      {value !== '' && brokenIcuQuoting(value) ? (
        <p role="alert" className="text-destructive text-[11.5px]">
          An apostrophe before a brace stops this text from showing. Double it: l&apos;&apos;
          {'{name}'}.
        </p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The cell editor
 * --------------------------------------------------------------------------------------------- */

export interface CellEditorProps {
  value: string;
  locale: string;
  sourceText: string;
  type: 'text' | 'plural';
  onSave: (text: string) => void;
  onCancel: () => void;
  /** Absent outside the table: Tab then moves focus normally. */
  onAdvance?: (text: string, direction: 1 | -1) => void;
  /** `cell` sits inside a table cell; `large` is focus mode and the mobile sheet. */
  size?: 'cell' | 'large';
  /** Blur commits, as in the old grid (a stray click must not lose typing). Off outside the table. */
  commitOnBlur?: boolean;
  /** Report the draft as it changes (focus mode's character count and ⌘↵). */
  onDraftChange?: (text: string) => void;
  /** Off in focus mode, where `J`/`K` must reach the page until the person clicks in. */
  autoFocus?: boolean;
}

/**
 * The inline editor with the old grid's keyboard flow, placeholder chips under the text, a plural
 * editor (one field per category) for plural cells, and the cell's own direction for RTL locales.
 */
export function CellEditorV2({
  value,
  locale,
  sourceText,
  type,
  onSave,
  onCancel,
  onAdvance,
  size = 'cell',
  commitOnBlur = size === 'cell',
  onDraftChange,
  autoFocus = true,
}: CellEditorProps) {
  const [draft, setDraftState] = useState(value);
  const setDraft = (next: string) => {
    setDraftState(next);
    onDraftChange?.(next);
  };
  const settled = useRef(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const rtl = isRtlLocale(locale);
  const pluralMode = isPluralCell(type, value, sourceText);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // ⌘↵ / ctrl+↵ belongs to the page (focus mode's "review and next"), not to the editor.
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) return;
    const action = editorKeyAction(event);
    if (action === null) return;
    // Inside the plural fields Tab walks the fields; only Enter and Esc belong to the editor.
    if (action.kind === 'advance' && (pluralMode || onAdvance === undefined)) return;
    event.preventDefault();
    event.stopPropagation();
    settled.current = true;
    if (action.kind === 'save') onSave(draft);
    else if (action.kind === 'cancel') onCancel();
    else onAdvance?.(draft, action.direction);
  };

  const insert = (token: string) => {
    const node = textRef.current;
    if (node === null) {
      setDraft(`${draft}${token}`);
      return;
    }
    const start = node.selectionStart;
    const end = node.selectionEnd;
    const next = `${draft.slice(0, start)}${token}${draft.slice(end)}`;
    setDraft(next);
    requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    <div
      data-slot="cell-editor"
      className={cn(
        'bg-card border-primary ring-ring/20 rounded-control overflow-hidden border ring-[3px]',
      )}
      onBlur={(event) => {
        if (!commitOnBlur || settled.current) return;
        // Focus moving between the editor's own fields (plural forms, chips) is not leaving it.
        if (event.currentTarget.contains(event.relatedTarget)) return;
        settled.current = true;
        onSave(draft);
      }}
    >
      <div className="p-1.5">
        {pluralMode ? (
          <PluralFields
            locale={locale}
            sourceText={sourceText}
            value={draft}
            onChange={setDraft}
            onKeyDown={onKeyDown}
            autoFocus={autoFocus}
          />
        ) : (
          <textarea
            ref={textRef}
            rows={size === 'large' ? 5 : 2}
            autoFocus={autoFocus}
            dir={rtl ? 'rtl' : 'ltr'}
            value={draft}
            aria-label={`${languageName(locale)} text`}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            onKeyDown={onKeyDown}
            className={cn(
              'text-foreground block w-full resize-none bg-transparent px-1.5 py-1 leading-[1.45] outline-none',
              size === 'large' ? 'text-[15px]' : 'text-[13px]',
              rtl && 'text-right',
            )}
          />
        )}
      </div>
      <div
        dir="ltr"
        className="border-border bg-muted text-muted-foreground flex flex-wrap items-center gap-2 border-t px-2 py-1 text-[11px]"
      >
        {pluralMode ? null : (
          <PlaceholderChips sourceText={sourceText} draft={draft} onInsert={insert} />
        )}
        <span className="flex-1" />
        <span className="inline-flex items-center gap-1">
          <Kbd>↵</Kbd> save
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>esc</Kbd> cancel
        </span>
        {onAdvance === undefined || pluralMode ? null : (
          <span className="inline-flex items-center gap-1">
            <Kbd>⇥</Kbd> next
          </span>
        )}
      </div>
    </div>
  );
}
