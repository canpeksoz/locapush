import { useMemo, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { extractPlaceholders, isRtlLocale, type KeyType } from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';
import { historySentence, historyWhen } from '@/routes/keys/KeyHistory';
import { cn } from '@/lib/utils';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Dot,
  Pill,
  SegmentedControl,
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SkeletonGroup,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@/ui';
import { cellDot, cellUiStatus, useKeyHistoryV2 } from '@/v2/data/keys';
import { useReturnFocus } from '@/v2/palette/use-return-focus';
import { PluralFields, isPluralCell } from './editors';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './menu';
import { AUTO_TRANSLATED, languageName } from './shared';

export interface KeySheetSave {
  record: KeyRecord;
  description: string;
  tags: string[];
  type: KeyType;
  /** Locale to new text, only for the locales that changed (source included). */
  translations: Record<string, string>;
}

export interface KeySheetProps {
  record: KeyRecord | null;
  sourceLocale: string;
  /** Every target locale of the project, in the project's order. */
  locales: readonly string[];
  /** The target shown first: the column the person came from, or the first one on screen. */
  initialLocale: string;
  projectId: string;
  uid: string;
  canEdit: boolean;
  saving: boolean;
  error: string | null;
  /** Resolves true once every write landed; false leaves the edits in place. */
  onSave: (save: KeySheetSave) => Promise<boolean>;
  onMarkReviewed: (record: KeyRecord, locale: string) => void;
  onDeprecate: (record: KeyRecord, deprecated: boolean) => void;
  onClose: () => void;
}

/**
 * The key sheet (KeySheet artboard): details and history, Mark reviewed and Save in the footer,
 * Deprecate in the overflow menu — never a delete. Closing with unsaved edits asks first (audit
 * Q2). Comments are out of scope for this release (brief 3.2), so the tab is not drawn.
 */
export function KeySheet(props: KeySheetProps) {
  if (props.record === null) return null;
  return (
    <KeySheetBody
      key={`${props.record.id}:${props.initialLocale}`}
      {...props}
      record={props.record}
    />
  );
}

function KeySheetBody({
  record,
  sourceLocale,
  locales,
  initialLocale,
  projectId,
  uid,
  canEdit,
  saving,
  error,
  onSave,
  onMarkReviewed,
  onDeprecate,
  onClose,
}: KeySheetProps & { record: KeyRecord }) {
  // The sheet is opened from a row button with no Radix Trigger, so Radix would drop focus on
  // <body> when it closes. Hand it back to whatever opened it (brief 7.2: dialogs return focus).
  const onCloseAutoFocus = useReturnFocus(true);
  const targets = useMemo(
    () => locales.filter((locale) => locale !== sourceLocale),
    [locales, sourceLocale],
  );
  const [active, setActive] = useState(
    targets.includes(initialLocale) ? initialLocale : (targets[0] ?? ''),
  );
  const [description, setDescription] = useState(record.description);
  const [tags, setTags] = useState<string[]>(record.tags);
  /**
   * What the metadata was at open or at the last save. Dirtiness is measured against THIS, not the
   * record, because the record catches up only when the listener delivers the write: comparing to
   * it would call a just-saved sheet unsaved for that moment.
   */
  const [baseline, setBaseline] = useState({
    description: record.description,
    tags: record.tags,
    type: record.type,
  });
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  const [type, setType] = useState<KeyType>(record.type);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [confirmClose, setConfirmClose] = useState(false);
  const history = useKeyHistoryV2(projectId, record.id);

  const sourceText = texts[sourceLocale] ?? record.translations[sourceLocale] ?? '';
  const changedTexts = Object.fromEntries(
    Object.entries(texts).filter(([locale, text]) => text !== (record.translations[locale] ?? '')),
  );
  const dirty =
    description !== baseline.description ||
    tags.join('\0') !== baseline.tags.join('\0') ||
    type !== baseline.type ||
    Object.keys(changedTexts).length > 0 ||
    (tagDraft !== null && tagDraft.trim() !== '');

  const attention = targets.filter(
    (locale) => cellUiStatus(record, locale, sourceLocale) === 'attention',
  );
  const sourceChanged = targets.filter(
    (locale) => cellUiStatus(record, locale, sourceLocale) === 'outdated',
  );

  const requestClose = () => {
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  const save = async () => {
    const pendingTag = tagDraft?.trim() ?? '';
    const finalTags = pendingTag === '' ? tags : [...new Set([...tags, pendingTag])];
    setTags(finalTags);
    setTagDraft(null);
    const saved = await onSave({
      record,
      description,
      tags: finalTags,
      type,
      translations: changedTexts,
    });
    if (saved) {
      setTexts({});
      setBaseline({ description, tags: finalTags, type });
    }
  };

  const field = (locale: string) => {
    const value = texts[locale] ?? record.translations[locale] ?? '';
    const set = (next: string) => {
      setTexts((current) => ({ ...current, [locale]: next }));
    };
    if (isPluralCell(type, value, sourceText) || (type === 'plural' && value === '')) {
      return (
        <PluralFields
          locale={locale}
          sourceText={locale === sourceLocale ? '' : sourceText}
          value={value}
          onChange={set}
          readOnly={!canEdit}
        />
      );
    }
    return (
      <Textarea
        value={value}
        rows={2}
        readOnly={!canEdit}
        dir={isRtlLocale(locale) ? 'rtl' : 'ltr'}
        aria-label={`${languageName(locale)} text`}
        onChange={(event) => {
          set(event.target.value);
        }}
      />
    );
  };

  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          // Escape, the close button and a click outside all arrive here, so the guard is one place.
          if (!open) requestClose();
        }}
      >
        <SheetContent width={480} onCloseAutoFocus={onCloseAutoFocus}>
          <SheetHeader>
            <SheetTitle className="font-mono text-[14px] font-medium">{record.name}</SheetTitle>
            <SheetDescription className="flex items-center gap-1.5">
              {attention.length > 0 ? (
                <>
                  <Dot status="attention" />
                  <span className="text-destructive">
                    Needs attention in {attention.length}{' '}
                    {attention.length === 1 ? 'language' : 'languages'}
                  </span>
                </>
              ) : sourceChanged.length > 0 ? (
                <>
                  <Dot status="outdated" />
                  <span>
                    Source changed in {sourceChanged.length}{' '}
                    {sourceChanged.length === 1 ? 'language' : 'languages'}
                  </span>
                </>
              ) : (
                <span>Key details</span>
              )}
              {record.deprecated === true ? <Pill className="ml-1">Deprecated</Pill> : null}
            </SheetDescription>
          </SheetHeader>

          <Tabs defaultValue="details" className="flex min-h-0 flex-1 flex-col">
            <TabsList>
              <TabsTrigger value="details">Details</TabsTrigger>
              <TabsTrigger value="history">History</TabsTrigger>
            </TabsList>

            <TabsContent value="details" className="flex min-h-0 flex-1 flex-col">
              <SheetBody className="flex flex-col gap-4">
                <label className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium">Description</span>
                  <Textarea
                    value={description}
                    rows={2}
                    readOnly={!canEdit}
                    placeholder="Where is this shown?"
                    onChange={(event) => {
                      setDescription(event.target.value);
                    }}
                  />
                </label>

                <div className="flex flex-wrap gap-6">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[13px] font-medium" id="key-type-label">
                      Type
                    </span>
                    <SegmentedControl
                      aria-label="Type"
                      value={type}
                      onValueChange={(next) => {
                        if (canEdit) setType(next);
                      }}
                      options={[
                        { value: 'text', label: 'Text' },
                        { value: 'plural', label: 'Plural' },
                      ]}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[13px] font-medium">Placeholders</span>
                    <div className="flex flex-wrap gap-1">
                      {extractPlaceholders(sourceText).length === 0 ? (
                        <span className="text-muted-foreground text-[12px]">None</span>
                      ) : (
                        extractPlaceholders(sourceText).map((name) => (
                          <Pill key={name} tone="primary" className="font-mono text-[11.5px]">
                            {`{${name}}`}
                          </Pill>
                        ))
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[13px] font-medium">Tags</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {tags.map((tag) => (
                        <Pill key={tag}>
                          {tag}
                          {canEdit ? (
                            <button
                              type="button"
                              aria-label={`Remove tag ${tag}`}
                              onClick={() => {
                                setTags(tags.filter((t) => t !== tag));
                              }}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              ×
                            </button>
                          ) : null}
                        </Pill>
                      ))}
                      {!canEdit ? null : tagDraft === null ? (
                        <Pill
                          appearance="dashed"
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            setTagDraft('');
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              setTagDraft('');
                            }
                          }}
                        >
                          + Tag
                        </Pill>
                      ) : (
                        <input
                          autoFocus
                          value={tagDraft}
                          aria-label="New tag"
                          onChange={(event) => {
                            setTagDraft(event.target.value);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              const next = tagDraft.trim();
                              if (next !== '' && !tags.includes(next)) setTags([...tags, next]);
                              setTagDraft(null);
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              event.stopPropagation();
                              setTagDraft(null);
                            }
                          }}
                          className="border-border-strong bg-card rounded-control h-6 w-24 border px-1.5 text-[12px] outline-none"
                        />
                      )}
                    </div>
                  </div>
                </div>

                <section
                  className="flex flex-col gap-1.5"
                  aria-label={`${languageName(sourceLocale)} source`}
                >
                  <span className="text-[13px] font-medium">
                    {languageName(sourceLocale)}{' '}
                    <span className="text-muted-foreground">· source</span>
                  </span>
                  {field(sourceLocale)}
                </section>

                {active === '' ? null : (
                  <section className="flex flex-col gap-1.5" aria-label={languageName(active)}>
                    <span className="flex items-center gap-1.5 text-[13px] font-medium">
                      {languageName(active)}
                      <SheetDot record={record} locale={active} sourceLocale={sourceLocale} />
                    </span>
                    {field(active)}
                  </section>
                )}

                {targets.length > 1 ? (
                  <section className="flex flex-col" aria-label="Other languages">
                    <span className="mb-1 text-[13px] font-medium">Other languages</span>
                    <ul className="divide-border-hairline divide-y">
                      {targets
                        .filter((locale) => locale !== active)
                        .map((locale) => {
                          const text = texts[locale] ?? record.translations[locale] ?? '';
                          const status = cellUiStatus(record, locale, sourceLocale);
                          return (
                            <li key={locale}>
                              <button
                                type="button"
                                onClick={() => {
                                  setActive(locale);
                                }}
                                aria-label={`Edit ${languageName(locale)}`}
                                className="hover:bg-accent focus-visible:ring-ring/40 grid w-full grid-cols-[40px_1fr_auto] items-center gap-2 rounded-[4px] px-1 py-2 text-left text-[13px] outline-none focus-visible:ring-2"
                              >
                                <span className="text-muted-foreground font-mono text-[12px]">
                                  {locale}
                                </span>
                                <span
                                  dir={isRtlLocale(locale) ? 'rtl' : 'ltr'}
                                  className={cn(
                                    'truncate',
                                    status === 'attention' && 'text-destructive',
                                    text === '' &&
                                      status !== 'attention' &&
                                      'text-muted-foreground',
                                  )}
                                >
                                  {text !== ''
                                    ? text
                                    : status === 'attention'
                                      ? 'Needs attention'
                                      : 'Not translated'}
                                </span>
                                <SheetDot
                                  record={record}
                                  locale={locale}
                                  sourceLocale={sourceLocale}
                                />
                              </button>
                            </li>
                          );
                        })}
                    </ul>
                  </section>
                ) : null}

                {error === null ? null : (
                  <p role="alert" className="text-destructive text-[12px]">
                    {error}
                  </p>
                )}
              </SheetBody>
            </TabsContent>

            <TabsContent value="history" className="min-h-0 flex-1">
              <SheetBody>
                {history.isPending ? (
                  <SkeletonGroup label="Loading history" className="flex flex-col gap-2">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-1/2" />
                  </SkeletonGroup>
                ) : history.error !== null ? (
                  <p role="alert" className="text-destructive text-[12px]">
                    We couldn&apos;t load the history. Close and reopen this key to try again.
                  </p>
                ) : history.data.length === 0 ? (
                  <p className="text-muted-foreground text-[13px]">No history yet.</p>
                ) : (
                  <ol className="flex flex-col gap-2.5">
                    {history.data.map((entry) => (
                      <li key={entry.id} className="text-[13px]">
                        <span>{historySentence(entry, uid, AUTO_TRANSLATED)}</span>
                        <span className="text-muted-foreground"> · {historyWhen(entry.at)}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </SheetBody>
            </TabsContent>
          </Tabs>

          <SheetFooter className="items-center justify-start">
            {canEdit ? (
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="secondary" size="md" icon aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </MenuTrigger>
                <MenuContent align="start">
                  <MenuItem
                    onSelect={() => {
                      onDeprecate(record, record.deprecated !== true);
                    }}
                  >
                    {record.deprecated === true ? 'Restore key' : 'Deprecate key'}
                  </MenuItem>
                </MenuContent>
              </Menu>
            ) : null}
            <span className="flex-1" />
            {canEdit && active !== '' ? (
              <Button
                variant="secondary"
                disabled={saving || dirty}
                title={dirty ? 'Save your changes first' : undefined}
                onClick={() => {
                  onMarkReviewed(record, active);
                }}
              >
                Mark reviewed
              </Button>
            ) : null}
            {canEdit ? (
              <Button
                variant="primary"
                disabled={!dirty || saving}
                onClick={() => {
                  void save();
                }}
              >
                Save
              </Button>
            ) : null}
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
        <DialogContent className="w-[420px]">
          <DialogHeader>
            <DialogTitle>Discard unsaved changes?</DialogTitle>
            <DialogDescription>Your edits to {record.name} have not been saved.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => {
                setConfirmClose(false);
              }}
            >
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmClose(false);
                onClose();
              }}
            >
              Discard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SheetDot({
  record,
  locale,
  sourceLocale,
}: {
  record: KeyRecord;
  locale: string;
  sourceLocale: string;
}) {
  const dot = cellDot(cellUiStatus(record, locale, sourceLocale));
  if (dot === null) return null;
  return (
    <Dot
      status={dot === 'source-changed' ? 'outdated' : 'attention'}
      label={dot === 'source-changed' ? 'Source changed' : 'Needs attention'}
    />
  );
}
