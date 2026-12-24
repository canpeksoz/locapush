import type { ReactNode } from 'react';

/** The heading block every settings sub page opens with. */
export function SettingsHeading({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-[18px] font-semibold">{title}</h2>
        <p className="text-muted-foreground mt-0.5 text-[13px]">{description}</p>
      </div>
      {actions}
    </div>
  );
}
