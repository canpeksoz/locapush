import {
  TriangleAlert,
  CircleCheck,
  CircleDashed,
  RefreshCw,
  Sparkles,
  Type,
  type LucideIcon,
} from 'lucide-react';

/**
 * The six translation states the redesign draws (guideline 3.2, Main
 * artboard). `attention` is the design's "Needs attention" (was Unroutable).
 * Labels are the user-facing copy; the old UI's labels are not changed.
 */
export type UiStatus = 'source' | 'empty' | 'machine' | 'reviewed' | 'outdated' | 'attention';

export const UI_STATUSES: readonly UiStatus[] = [
  'source',
  'empty',
  'machine',
  'reviewed',
  'outdated',
  'attention',
];

export interface StatusMeta {
  label: string;
  meaning: string;
  icon: LucideIcon;
  /** Tailwind classes for the tint, the text and the bar/dot. Literal so Tailwind sees them. */
  tint: string;
  text: string;
  dot: string;
}

export const STATUS_META: Record<UiStatus, StatusMeta> = {
  source: {
    label: 'Source',
    meaning: 'Original text',
    icon: Type,
    tint: 'bg-status-source',
    text: 'text-status-source-foreground',
    dot: 'bg-status-source-dot',
  },
  empty: {
    label: 'Not translated',
    meaning: 'No text yet in this language',
    icon: CircleDashed,
    tint: 'bg-status-empty',
    text: 'text-status-empty-foreground',
    dot: 'bg-status-empty-dot',
  },
  machine: {
    label: 'Auto translated',
    meaning: 'Auto translated, not reviewed',
    icon: Sparkles,
    tint: 'bg-status-machine',
    text: 'text-status-machine-foreground',
    dot: 'bg-status-machine-dot',
  },
  reviewed: {
    label: 'Reviewed',
    meaning: 'Approved by a person',
    icon: CircleCheck,
    tint: 'bg-status-reviewed',
    text: 'text-status-reviewed-foreground',
    dot: 'bg-status-reviewed-dot',
  },
  outdated: {
    label: 'Source changed',
    meaning: 'Source changed after review',
    icon: RefreshCw,
    tint: 'bg-status-outdated',
    text: 'text-status-outdated-foreground',
    dot: 'bg-status-outdated-dot',
  },
  attention: {
    label: 'Needs attention',
    meaning: "Can't auto translate, e.g. plural forms",
    icon: TriangleAlert,
    tint: 'bg-status-attention',
    text: 'text-status-attention-foreground',
    dot: 'bg-status-attention-dot',
  },
};
