/**
 * The panel's first disclosure.
 *
 * Radix's `Collapsible` from the `radix-ui` package that is already a dependency — the same source
 * as the dialog and the dropdown, so no new package and the same keyboard and ARIA behaviour.
 * Wrapped here rather than imported at three call sites so the trigger's affordance is decided once.
 */

import { Collapsible as RadixCollapsible } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Disclosure({
  title,
  summary,
  defaultOpen = false,
  tone = 'default',
  children,
}: {
  title: string;
  /** The one line shown whether it is open or closed; it is the reason to open it. */
  summary: string;
  defaultOpen?: boolean;
  tone?: 'default' | 'quiet';
  children: ReactNode;
}) {
  return (
    <RadixCollapsible.Root
      defaultOpen={defaultOpen}
      className={cn(
        'border-border-hairline rounded-md border',
        tone === 'quiet' ? 'bg-transparent' : 'bg-card',
      )}
    >
      <RadixCollapsible.Trigger className="group flex w-full cursor-pointer items-start gap-2 px-3 py-2.5 text-left">
        {/* The marker rotates rather than swapping glyphs: one element, and no reflow when it
            changes. `aria-expanded` is Radix's; this is decoration and is hidden from the tree. */}
        <span
          aria-hidden="true"
          className="text-placeholder mt-[3px] text-[10px] transition-transform group-data-[state=open]:rotate-90"
        >
          ▶
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] font-semibold">{title}</span>
          <span className="text-muted-foreground block text-[11.5px] leading-snug">{summary}</span>
        </span>
      </RadixCollapsible.Trigger>
      <RadixCollapsible.Content className="border-border-hairline border-t px-3 py-3">
        {children}
      </RadixCollapsible.Content>
    </RadixCollapsible.Root>
  );
}
