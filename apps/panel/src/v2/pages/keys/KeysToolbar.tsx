import type { RefObject } from 'react';
import { ChevronDown, MoreHorizontal, Plus, Sparkles } from 'lucide-react';
import { Button, Search, SegmentedControl } from '@/ui';
import { MAX_LOCALE_COLUMNS, type KeysTab } from '@/v2/data/keys';
import type { Density } from './KeysTable';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from './menu';
import { languageName } from './shared';

/**
 * The one toolbar of KeysSimple: status tabs with live counts, search (`/`), the column picker,
 * `⋯` (Import, Export, Focus mode, Show deprecated, Density), `Translate N missing` and `New key`.
 */
export function KeysToolbar({
  tab,
  onTabChange,
  counts,
  search,
  onSearchChange,
  searchRef,
  targets,
  columns,
  onColumnsChange,
  density,
  onDensityChange,
  missingCells,
  canEdit,
  onTranslateMissing,
  onNewKey,
  onImport,
  onExport,
  onFocusMode,
  showDeprecated,
  onShowDeprecatedChange,
  deprecatedCount,
}: {
  tab: KeysTab;
  onTabChange: (tab: KeysTab) => void;
  counts: Record<KeysTab, number>;
  search: string;
  onSearchChange: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  /** Every target locale of the project, in the project's order. */
  targets: readonly string[];
  columns: readonly string[];
  onColumnsChange: (next: string[]) => void;
  density: Density;
  onDensityChange: (density: Density) => void;
  missingCells: number;
  canEdit: boolean;
  onTranslateMissing: () => void;
  onNewKey: () => void;
  onImport: () => void;
  onExport: () => void;
  onFocusMode: () => void;
  /** Item 3: deprecated keys are hidden until this is on. */
  showDeprecated: boolean;
  onShowDeprecatedChange: (show: boolean) => void;
  /** How many keys of the project are deprecated, beside the switch. */
  deprecatedCount: number;
}) {
  const full = columns.length >= MAX_LOCALE_COLUMNS;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <SegmentedControl
        aria-label="Status"
        value={tab}
        onValueChange={onTabChange}
        options={[
          { value: 'all', label: 'All', count: counts.all },
          { value: 'review', label: 'To review', count: counts.review },
          { value: 'missing', label: 'Missing', count: counts.missing },
        ]}
      />
      <Search
        ref={searchRef}
        aria-label="Search keys and translations"
        value={search}
        onValueChange={onSearchChange}
        shortcut="/"
        className="w-[min(340px,100%)] min-w-[180px]"
      />
      <span className="flex-1" />

      <Menu>
        <MenuTrigger asChild>
          {/* The visible codes lead the name (WCAG 2.5.3, label in name); full names follow. */}
          <Button
            aria-label={`Languages shown: ${columns.join(', ')} (${columns.map(languageName).join(', ')})`}
          >
            <span className="max-w-[160px] truncate font-normal">{columns.join(', ')}</span>
            <ChevronDown aria-hidden="true" className="text-muted-foreground" />
          </Button>
        </MenuTrigger>
        <MenuContent className="max-h-[360px] overflow-y-auto">
          <MenuLabel>
            {full ? `Up to ${String(MAX_LOCALE_COLUMNS)} languages at a time` : 'Languages shown'}
          </MenuLabel>
          {targets.map((locale) => {
            const checked = columns.includes(locale);
            return (
              <MenuCheckboxItem
                key={locale}
                checked={checked}
                // The last column cannot be unticked, and a sixth cannot be ticked.
                disabled={(checked && columns.length === 1) || (!checked && full)}
                onSelect={(event) => {
                  event.preventDefault();
                }}
                onCheckedChange={(next) => {
                  onColumnsChange(
                    next === true
                      ? targets.filter((t) => t === locale || columns.includes(t))
                      : columns.filter((t) => t !== locale),
                  );
                }}
              >
                <span className="text-muted-foreground w-8 font-mono text-[12px]">{locale}</span>
                {languageName(locale)}
              </MenuCheckboxItem>
            );
          })}
        </MenuContent>
      </Menu>

      <Menu>
        <MenuTrigger asChild>
          <Button icon aria-label="More actions">
            <MoreHorizontal />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={onImport}>Import</MenuItem>
          <MenuItem onSelect={onExport}>Export</MenuItem>
          <MenuItem onSelect={onFocusMode}>Focus mode</MenuItem>
          <MenuSeparator />
          <MenuCheckboxItem
            checked={showDeprecated}
            // Nothing to show: offered, but not tickable. Unticking always stays possible.
            disabled={!showDeprecated && deprecatedCount === 0}
            onCheckedChange={(next) => {
              onShowDeprecatedChange(next === true);
            }}
          >
            Show deprecated
            <span className="text-muted-foreground ml-auto pl-3 font-mono text-[12px]">
              {deprecatedCount.toLocaleString('en-US')}
            </span>
          </MenuCheckboxItem>
          <MenuSeparator />
          <MenuLabel>Density</MenuLabel>
          <MenuRadioGroup
            value={density}
            onValueChange={(value) => {
              onDensityChange(value === 'comfortable' ? 'comfortable' : 'compact');
            }}
          >
            <MenuRadioItem value="compact">Compact</MenuRadioItem>
            <MenuRadioItem value="comfortable">Comfortable</MenuRadioItem>
          </MenuRadioGroup>
        </MenuContent>
      </Menu>

      {canEdit && missingCells > 0 ? (
        <Button
          className="border-primary-tint-strong bg-primary-tint text-primary-ink hover:bg-primary-tint-strong"
          onClick={onTranslateMissing}
        >
          <Sparkles aria-hidden="true" />
          Translate {missingCells.toLocaleString('en-US')} missing
        </Button>
      ) : null}
      {canEdit ? (
        <Button onClick={onNewKey} kbd="N">
          <Plus aria-hidden="true" />
          New key
        </Button>
      ) : null}
    </div>
  );
}
