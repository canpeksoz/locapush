import { useMemo, useState } from 'react';
import { LOCALES, isRtlLocale, type ProjectDoc } from '@locapush/shared';
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Pill,
  Search,
  SkeletonTable,
  type ComboboxOption,
} from '@/ui';
import { useProjectKeys, useSetTargetLocales } from '@/v2/data/project';
import { localeStats, removalImpact, targetLocales } from '../overview/model';
import { Card, OverflowMenu, formatCount, localeName, percent, plural } from '../overview/parts';
import { SettingsHeading } from './heading';

/**
 * Languages: the project's target languages as a table.
 *
 * REMOVING A LANGUAGE ALWAYS ASKS FIRST (ux-audit Q1, P0). On a project with keys the server pass
 * deletes that language's text on every key, with no undo, so the confirm dialog states how many
 * translations go (and how many of them a person reviewed) before anything is sent.
 */
export function LanguagesSettings({
  projectId,
  project,
}: {
  projectId: string;
  project: ProjectDoc;
}) {
  const keysQuery = useProjectKeys(projectId);
  const save = useSetTargetLocales(projectId, project.keyCount);
  const [query, setQuery] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);

  const targets = targetLocales(project);
  const stats = useMemo(
    () => (keysQuery.data === undefined ? null : localeStats(keysQuery.data, project)),
    [keysQuery.data, project],
  );
  const addOptions = useMemo<ComboboxOption[]>(
    () =>
      LOCALES.filter(
        (info) => info.code !== project.sourceLocale && !targets.includes(info.code),
      ).map((info) => ({
        value: info.code,
        label: info.englishName,
        code: info.code,
        keywords: [info.nativeName],
        ...(info.rtl ? { badge: 'RTL' } : {}),
      })),
    [project.sourceLocale, targets],
  );

  const needle = query.trim().toLowerCase();
  const shown = targets
    .filter(
      (locale) =>
        needle === '' ||
        locale.toLowerCase().includes(needle) ||
        localeName(locale).toLowerCase().includes(needle),
    )
    .sort((a, b) => localeName(a).localeCompare(localeName(b)));

  const impact =
    removing === null || keysQuery.data === undefined
      ? null
      : removalImpact(keysQuery.data, removing);

  return (
    <>
      <SettingsHeading
        title="Languages"
        description={`${plural(targets.length, 'language', 'languages')} besides ${localeName(project.sourceLocale)}. Removing one takes it out of apps on the next publish.`}
        actions={
          <div className="w-[220px]">
            <Combobox
              aria-label="Add language"
              placeholder="+ Add language"
              searchPlaceholder="Search languages"
              options={addOptions}
              value={null}
              disabled={save.isPending}
              onValueChange={(code) => {
                save.save([...project.locales, code]);
              }}
            />
          </div>
        }
      />
      {save.error === null ? null : (
        <p role="alert" className="text-destructive mb-3 text-[13px]">
          {save.error}
        </p>
      )}
      {save.outcome === null ? null : (
        <p role="status" className="text-muted-foreground mb-3 text-[13px]">
          {save.outcome}
        </p>
      )}
      <Card>
        <div className="border-border border-b p-3">
          <Search
            value={query}
            onValueChange={setQuery}
            aria-label="Search languages"
            placeholder={`Search ${plural(targets.length, 'language', 'languages')}`}
            className="max-w-[260px]"
          />
        </div>
        {stats === null ? (
          <SkeletonTable label="Counting translations" rows={5} columns={3} className="p-4" />
        ) : shown.length === 0 ? (
          <p className="text-muted-foreground px-4 py-6 text-center text-[13px]">
            {targets.length === 0
              ? 'No languages yet. Add the first one above.'
              : 'No language matches.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-[13px]">
              <thead>
                <tr className="text-muted-foreground border-border border-b text-left text-[12px]">
                  <th scope="col" className="px-4 py-2 font-medium">
                    Language
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Translated
                  </th>
                  <th scope="col" className="px-4 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((locale) => {
                  const row = stats.find((entry) => entry.locale === locale);
                  return (
                    <tr
                      key={locale}
                      className="border-border even:bg-zebra border-b last:border-b-0"
                    >
                      <td className="px-4 py-2">
                        <span className="text-muted-foreground mr-3 inline-block w-12 font-mono text-[12px]">
                          {locale}
                        </span>
                        {localeName(locale)}
                        {isRtlLocale(locale) ? (
                          <Pill appearance="outline" className="ml-2">
                            RTL
                          </Pill>
                        ) : null}
                      </td>
                      <td className="px-4 py-2">
                        {row === undefined ? '—' : `${String(percent(row.translated, row.total))}%`}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <OverflowMenu
                          label={`More actions for ${localeName(locale)}`}
                          items={[
                            {
                              label: 'Remove language',
                              destructive: true,
                              disabled: save.isPending,
                              onSelect: () => {
                                setRemoving(locale);
                              },
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing === null ? '' : localeName(removing)}?</DialogTitle>
            <DialogDescription>
              {impact === null
                ? 'Counting the translations this deletes.'
                : impact.translations === 0
                  ? 'No translations exist in this language yet, so nothing is deleted.'
                  : `This permanently deletes ${plural(impact.translations, 'translation', 'translations')}${
                      impact.reviewed > 0
                        ? `, ${formatCount(impact.reviewed)} of them reviewed`
                        : ''
                    }. Apps stop getting this language on the next publish.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => {
                setRemoving(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={impact === null || save.isPending}
              onClick={() => {
                if (removing === null) return;
                save.save(project.locales.filter((locale) => locale !== removing));
                setRemoving(null);
              }}
            >
              {impact === null || impact.translations === 0
                ? 'Remove language'
                : `Delete ${plural(impact.translations, 'translation', 'translations')}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
