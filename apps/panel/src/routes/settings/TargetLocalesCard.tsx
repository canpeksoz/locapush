/**
 * The target-locale list, editable while the project has no keys and locked once it has.
 *
 * WHY THE KEY COUNT DECIDES. Every key carries its own `translations` and `status` maps, frozen at
 * creation from the project's locale list. On a project with keys, adding a locale to this list
 * alone is worse than doing nothing: `localesNeedingMachineTranslation` iterates a key's OWN status
 * map, so the locale is never translated, and `coverageByLocale` counts a key with no entry as not
 * present at all — with `percent` returning 100 for a zero total, the publish card would report the
 * locale **fully translated** while its bundle shipped `{}`. Opening that hole on every key is an
 * all-or-nothing pass over the whole collection, which is a Cloud Function's job. With zero keys
 * there are no holes to open, so the one write is the entire operation. See
 * `project-settings.ts`, which holds the transaction and the argument.
 *
 * THE CONSTRAINT IS SAID WHILE THE EDITOR STILL WORKS, not when it stops. The moment an import
 * lands, `keyCount` leaves zero and this card locks — so the sentence that explains it has to be on
 * screen BEFORE that, while there is still something the reader can do about it. A rule discovered
 * by hitting it is a rule we failed to state.
 *
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 * THE CARD NO LONGER LOCKS, since 2026-09-15. The Cloud Function the sentence above pointed at
 * exists: `functions/src/projects/set-locales.ts`, a three-phase pass whose ordering makes a
 * half-finished run harmless. It stopped being a backlog item and became a blocker the day the
 * locale registry started recognising `es-MX`, `pt-PT` and `fr-CA` while the one project that wants
 * them carried 428 keys.
 *
 * SO THE CARD PICKS A PATH INSTEAD OF REFUSING, and both are complete for the case they serve:
 *
 *   keyCount === 0   the browser write, in a transaction — no keys to backfill, so the single
 *                    project-document write IS the operation, and it costs no deploy
 *   keyCount > 0     the callable, which rewrites every key's maps and reports what it changed
 *
 * The copy still explains the difference, because the second path can take minutes on a large
 * project and a reader who was told nothing would think the button had missed.
 */

import { useState } from 'react';
import { isRtlLocale, type LocaleInfo } from '@locapush/shared';
import { LocaleSearch } from '@/components/LocaleSearch';
import { Pill } from '@/components/ui/pill';
import { db, functions } from '@/lib/firebase';
import { Card, CardCopy, CardTitle } from '@/routes/settings/card';
import { count, localeName } from '@/routes/settings/format';
import { parseLocalePaste, type LocalePasteResult } from '@/routes/settings/locale-paste';
import { useSetProjectLocales } from '@/routes/settings/project-settings';
import {
  describeSetLocalesFailure,
  describeSetLocalesOutcome,
  useSetProjectLocalesOnServer,
} from '@/routes/settings/set-locales-callable';

/**
 * How many locale chips are drawn before the overflow control takes over.
 *
 * From the artboard, not from taste: `1f` draws 14 chips and then `+ 41 more`, over a project with
 * 55 targets. Fifty-five chips is not a list anybody reads. It is a BUTTON rather than a line,
 * because a locale hidden behind it is a locale that cannot be removed.
 */
const MAX_LOCALE_CHIPS = 14;

export function TargetLocalesCard({
  projectId,
  sourceLocale,
  locales,
  keyCount,
}: {
  projectId: string;
  sourceLocale: string;
  locales: readonly string[];
  keyCount: number;
}) {
  /*
   * WHICH PATH, decided by the same number that used to decide whether there was one at all. The
   * browser write refuses above zero keys from inside its own transaction, so this is not the guard
   * — it is the routing, and the guard still stands behind it.
   */
  const onServer = keyCount > 0;
  const browserSave = useSetProjectLocales(db, { projectId });
  const serverSave = useSetProjectLocalesOnServer(functions, { projectId });
  const pending = browserSave.isPending || serverSave.isPending;

  const [expanded, setExpanded] = useState(false);
  const [paste, setPaste] = useState('');

  // Direction follows the language, so it is read from the registry rather than from
  // `ProjectDoc.rtlLocales` — `createProject` and `setProjectLocales` both derive that field with
  // this same call, and reading the derived copy here would be one more place for the two to drift.
  const rtlCount = locales.filter((locale) => isRtlLocale(locale)).length;
  const shown = expanded ? locales : locales.slice(0, MAX_LOCALE_CHIPS);
  const overflow = locales.length - shown.length;

  const keysNote = `all ${count(keyCount)} ${keyCount === 1 ? 'key' : 'keys'}`;
  const parsed: LocalePasteResult = parseLocalePaste(paste, { sourceLocale, existing: locales });
  const pasteRtl = parsed.recognised.filter((info) => info.rtl).length;

  const apply = (next: readonly string[], onDone?: () => void): void => {
    const options = onDone === undefined ? undefined : { onSuccess: onDone };
    if (onServer) serverSave.mutate(next, options);
    else browserSave.mutate(next, options);
  };

  const addAll = (added: readonly LocaleInfo[]): void => {
    apply([...locales, ...added.map((info) => info.code)], () => {
      setPaste('');
    });
  };

  return (
    <Card>
      <div className="mb-1 flex items-baseline justify-between">
        <CardTitle>Target locales</CardTitle>
        <span className="text-faint text-[11.5px]">
          {count(locales.length)} {locales.length === 1 ? 'locale' : 'locales'} · {count(rtlCount)}{' '}
          RTL
        </span>
      </div>
      <CardCopy>New source strings are machine-translated to every locale here.</CardCopy>

      {/* WHAT PRESSING IT COSTS, said before it is pressed, and it differs by a lot between the
          two paths. On an empty project the change is one document write. On a project with keys it
          rewrites every key, which is minutes on a large one — and a reader told nothing would
          think the button had missed. */}
      <p className="border-border-hairline text-muted-foreground mb-3 rounded-md border bg-[#fbfaf6] px-3 py-2 text-[11.5px] leading-[1.55]">
        {onServer ? (
          <>
            <strong className="font-semibold">
              Changing the list here rewrites every one of this project&rsquo;s {keysNote}.
            </strong>{' '}
            Each key carries its own translations and status map, so a locale is only real once it
            has been opened as an empty cell on all of them. The server does it in one pass and
            reports what changed; it can take a minute. Nothing is translated by this — press
            Translate for that.
          </>
        ) : (
          <>
            <strong className="font-semibold">This project has no keys yet</strong>, so changing the
            list is a single write. Once keys exist — an import is usually the first — the same
            change becomes a pass over every key, which the server does for you.
          </>
        )}
      </p>

      <div className="mb-3 flex flex-wrap gap-1.5">
        {shown.map((code) => (
          <span
            key={code}
            className="border-border bg-muted inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px]"
          >
            <span className="font-mono text-[11px] font-medium text-[#3e3e45]">{code}</span>
            <span className="text-[#55555c]">{localeName(code)}</span>
            {isRtlLocale(code) ? (
              <Pill tone="rtl" className="px-1.5 py-0 text-[9.5px] tracking-[.4px]">
                RTL
              </Pill>
            ) : null}
            <button
              type="button"
              disabled={pending}
              aria-label={`Remove ${code}`}
              onClick={() => {
                apply(locales.filter((entry) => entry !== code));
              }}
              className="text-placeholder hover:text-foreground text-[11px] disabled:cursor-default disabled:opacity-60"
            >
              ✕
            </button>
          </span>
        ))}
        {overflow > 0 ? (
          <button
            type="button"
            onClick={() => {
              setExpanded(true);
            }}
            className="text-faint self-center px-1 text-[12px] hover:underline"
          >
            + {count(overflow)} more
          </button>
        ) : null}
      </div>

      <div className="flex flex-col gap-3">
        <LocaleSearch
          label="Add locale"
          placeholder="Search by name or code…"
          exclude={[...locales, sourceLocale]}
          onPick={(info) => {
            addAll([info]);
          }}
        />

        {/*
            The paste field, beside the search rather than instead of it. The search adds one per
            query and the first real project needs 55; a list an app already has, pasted once, is
            the difference between one action and fifty-five.
          */}
        <div>
          <label
            htmlFor="locale-paste"
            className="text-subtle-foreground mb-1 block text-[10.5px] font-semibold tracking-[.5px] uppercase"
          >
            Or paste a list
          </label>
          <textarea
            id="locale-paste"
            rows={2}
            value={paste}
            aria-label="Paste locale codes"
            placeholder="tr, de, fr, pt-BR, ar, zh-Hans…"
            onChange={(event) => {
              setPaste(event.target.value);
            }}
            className="border-input bg-card placeholder:text-placeholder focus-visible:border-primary w-full resize-none rounded-md border px-2.5 py-1.5 font-mono text-[12px] outline-none"
          />

          {paste.trim() === '' ? null : (
            <div role="status" className="mt-1.5 flex flex-col gap-1 text-[11.5px]">
              <p className="text-foreground">
                <strong className="font-semibold">
                  {count(parsed.recognised.length)} recognised
                </strong>
                {parsed.recognised.length > 0 ? (
                  <>
                    {' '}
                    · {count(pasteRtl)} RTL ·{' '}
                    <span className="text-muted-foreground font-mono text-[11px]">
                      {parsed.recognised.map((info) => info.code).join(' ')}
                    </span>
                  </>
                ) : null}
              </p>
              {/* Verbatim, so a typo is visible rather than described. */}
              {parsed.unrecognised.length === 0 ? null : (
                <p className="text-destructive">
                  {count(parsed.unrecognised.length)} not recognised and will be skipped:{' '}
                  <span className="font-mono text-[11px]">{parsed.unrecognised.join(' ')}</span>
                </p>
              )}
              {parsed.alreadyTargeted.length === 0 ? null : (
                <p className="text-muted-foreground">
                  {count(parsed.alreadyTargeted.length)} already targeted:{' '}
                  <span className="font-mono text-[11px]">{parsed.alreadyTargeted.join(' ')}</span>
                </p>
              )}
              {parsed.repeated.length === 0 ? null : (
                <p className="text-muted-foreground">
                  Repeated in the list, counted once:{' '}
                  <span className="font-mono text-[11px]">{parsed.repeated.join(' ')}</span>
                </p>
              )}
              {parsed.sourceLocale === null ? null : (
                <p className="text-muted-foreground">
                  {parsed.sourceLocale} is this project&rsquo;s source locale, so it is not a target
                  and was skipped.
                </p>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={parsed.recognised.length === 0 || pending}
            onClick={() => {
              addAll(parsed.recognised);
            }}
            className="mt-2 rounded-md border border-[#c9ceea] bg-white px-3.5 py-1.5 text-[12.5px] font-semibold text-[#3d4bc0] disabled:opacity-60"
          >
            {pending
              ? 'Adding…'
              : `Add ${count(parsed.recognised.length)} ${parsed.recognised.length === 1 ? 'locale' : 'locales'}`}
          </button>
        </div>
      </div>

      {browserSave.error !== null && (
        <p role="alert" className="text-destructive mt-2.5 text-[11.5px]">
          {browserSave.error.message}
        </p>
      )}
      {serverSave.error !== null && (
        <p role="alert" className="text-destructive mt-2.5 text-[11.5px]">
          {describeSetLocalesFailure(serverSave.error)}
        </p>
      )}
      {/* A pass over every key deserves a sentence with numbers in it rather than silence. */}
      {serverSave.data !== undefined && serverSave.error === null && (
        <p role="status" className="text-muted-foreground mt-2.5 text-[11.5px]">
          {describeSetLocalesOutcome(serverSave.data)}
        </p>
      )}
    </Card>
  );
}
