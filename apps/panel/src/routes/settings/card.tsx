/**
 * The Settings tab's card frame.
 *
 * Lifted out of `SettingsScreen.tsx` when the target-locale card grew its own file: two components
 * that must look identical cannot each own a copy of the class list. These are deliberately NOT the
 * shadcn `components/ui/card.tsx` exports — Settings has never used those, and the artboard's
 * padding and type sizes are its own.
 */

import type { ReactNode } from 'react';

export function Card({ children }: { children: ReactNode }) {
  return <div className="bg-card border-border rounded-lg border p-[18px]">{children}</div>;
}

export function CardTitle({ children }: { children: ReactNode }) {
  return <div className="text-[13px] font-semibold">{children}</div>;
}

export function CardCopy({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground mt-1 mb-2.5 text-[12px]">{children}</p>;
}
