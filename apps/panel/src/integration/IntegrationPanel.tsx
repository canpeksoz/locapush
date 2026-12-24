/**
 * The integration content as a panel: a platform selector, collapsed sections, and the two copy
 * buttons.
 *
 * ONE COMPONENT FOR THREE PLACEMENTS — the Settings card, the docs page and the post-create step —
 * with only `defaultOpen` and the surrounding chrome differing. A second copy of the layout would
 * be a second place for the platform selector to fall behind the content.
 */

import { useMemo, useState } from 'react';
import type { ProjectPlatform } from '@locapush/shared';
import { CopyButton } from '@/components/ui/copy-button';
import { Disclosure } from '@/components/ui/collapsible';
import { SectionBody } from '@/integration/Blocks';
import { PLATFORMS, platformDoc } from '@/integration/content';
import { renderSetupPrompt } from '@/integration/render-prompt';
import { substitute, type IntegrationValues } from '@/integration/values';
import { cn } from '@/lib/utils';

export function IntegrationPanel({
  values,
  platform,
  openFirstSection = false,
}: {
  values: IntegrationValues;
  /** The project's own platform, which is what the selector starts on. */
  platform: ProjectPlatform;
  /** The docs page opens the first section; a card in Settings opens none. */
  openFirstSection?: boolean;
}) {
  const [selected, setSelected] = useState<string>(platform);
  const doc = useMemo(() => platformDoc(selected), [selected]);
  const prompt = useMemo(() => renderSetupPrompt(doc, values), [doc, values]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {PLATFORMS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={entry.id === selected}
            onClick={() => {
              setSelected(entry.id);
            }}
            className={cn(
              'cursor-pointer rounded-full border px-2.5 py-1 text-[11.5px]',
              entry.id === selected
                ? 'border-primary bg-primary-tint text-primary-ink font-semibold'
                : 'border-input text-muted-foreground bg-white',
            )}
          >
            {entry.name}
            {/* The absence of an SDK is on the CHOICE, not only inside the page: a reader deciding
                which tab to open is exactly who needs to know it. */}
            {entry.sdk !== undefined ? null : <span className="text-placeholder"> · no SDK</span>}
          </button>
        ))}
      </div>

      <p className="text-[12px] leading-relaxed text-[#3e3e45]">{substitute(doc.intro, values)}</p>

      <div className="flex flex-wrap gap-2">
        <CopyButton label="Copy setup prompt" text={() => prompt} />
      </div>

      <div className="flex flex-col gap-1.5">
        {doc.sections.map((section, index) => (
          <Disclosure
            key={section.id}
            title={section.title}
            summary={substitute(section.summary, values)}
            defaultOpen={openFirstSection && index === 0}
          >
            <SectionBody section={section} values={values} />
          </Disclosure>
        ))}
      </div>
    </div>
  );
}
