import { useState } from 'react';
import { X } from 'lucide-react';
import { findLocale, LOCALES } from '@locapush/shared';
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  type ComboboxOption,
} from '@/ui';

function languageName(code: string): string {
  return findLocale(code)?.englishName ?? code;
}

/**
 * A translator's languages: the chosen ones as removable chips, and a Combobox to add one more.
 * The guideline forbids a native select, and the M1 Combobox is single-valued, so a multi-pick is
 * "pick to add" plus chips rather than a second component.
 */
export function LanguageScopeField({
  available,
  value,
  onChange,
  labelId,
}: {
  /** Codes to offer; the workspace's project languages, or every known language as a fallback. */
  available: readonly string[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  /** Id of the visible label naming the field. */
  labelId: string;
}) {
  const pool = available.length > 0 ? available : LOCALES.map((l) => l.code);
  const options: ComboboxOption[] = pool
    .filter((code) => !value.includes(code))
    .map((code) => ({ value: code, label: languageName(code), code }));
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-labelledby={labelId}>
          {value.map((code) => (
            <li
              key={code}
              className="border-border-strong bg-card rounded-control inline-flex h-[26px] items-center gap-1 border pr-1 pl-2 text-[12px]"
            >
              <span className="font-mono">{code}</span>
              <button
                type="button"
                aria-label={`Remove ${languageName(code)}`}
                onClick={() => onChange(value.filter((c) => c !== code))}
                className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/30 inline-flex size-5 items-center justify-center rounded-sm outline-none focus-visible:ring-[3px]"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Combobox
        aria-labelledby={labelId}
        options={options}
        value={null}
        onValueChange={(code) => onChange([...value, code])}
        placeholder="Add a language"
        searchPlaceholder="Search languages"
        emptyText="No more languages"
      />
    </div>
  );
}

/** Edit a translator's languages (or choose them when someone becomes a translator). */
export function LanguageScopeDialog({
  open,
  onOpenChange,
  who,
  initial,
  available,
  pending,
  onSave,
  onCloseAutoFocus,
}: {
  onCloseAutoFocus?: (event: Event) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  who: string;
  initial: readonly string[];
  available: readonly string[];
  pending: boolean;
  onSave: (locales: string[]) => void;
}) {
  const [value, setValue] = useState<string[]>([...initial]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setValue([...initial]);
        onOpenChange(next);
      }}
    >
      <DialogContent className="w-[480px]" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Languages for {who}</DialogTitle>
          <DialogDescription>
            Translators can only edit and review these languages.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <span id="scope-dialog-label" className="text-[13px] font-medium">
            Languages
          </span>
          <LanguageScopeField
            labelId="scope-dialog-label"
            available={available}
            value={value}
            onChange={setValue}
          />
          {value.length === 0 && (
            <p className="text-muted-foreground text-[12px]">Pick at least one language.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={value.length === 0 || pending}
            onClick={() => onSave(value)}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
