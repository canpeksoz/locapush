/**
 * The redesign component library (Milestone 1). Everything here expects to be
 * rendered inside a `UiRoot`, which scopes the v2 tokens and fonts and gives
 * overlays a portal container. The old UI keeps using `@/components/ui`.
 */
export { UiRoot, type UiRootProps } from './root';
export { usePortalContainer } from './root-context';
export {
  Button,
  buttonVariants,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
} from './button';
export { Kbd, type KbdProps } from './kbd';
export { Input, Textarea, fieldClasses, type InputProps, type TextareaProps } from './input';
export { Search, type SearchProps } from './search';
export { Combobox, type ComboboxOption, type ComboboxProps } from './combobox';
export { SegmentedControl, type SegmentedControlProps, type SegmentedOption } from './segmented';
export { FilterChip, AddFilterButton, type FilterChipProps } from './filter-chip';
export {
  Pill,
  ReleasePill,
  StatusPill,
  type PillProps,
  type PillTone,
  type ReleaseState,
} from './pill';
export { Dot, StatusBar, type DotProps, type DotTone } from './dot';
export { STATUS_META, UI_STATUSES, type StatusMeta, type UiStatus } from './status';
export {
  ProgressBar,
  ProgressRing,
  type ProgressBarProps,
  type ProgressRingProps,
  type ProgressTone,
} from './progress';
export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetBody,
  SheetFooter,
  type SheetContentProps,
} from './sheet';
export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogOverlay,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  type DialogContentProps,
} from './dialog';
export { Tabs, TabsList, TabsTrigger, TabsContent } from './tabs';
export { ToastProvider } from './toast';
export { useToast, type ToastApi, type ToastInput, type ToastTone } from './toast-context';
export {
  Skeleton,
  SkeletonGroup,
  SkeletonTable,
  type SkeletonGroupProps,
  type SkeletonTableProps,
} from './skeleton';
export { CodeBlock, type CodeBlockProps, type CodeFile } from './code-block';
export { EmptyState, type EmptyStateProps } from './empty-state';
export { UsageMeter, UPGRADE_THRESHOLD, type UsageMeterProps } from './usage-meter';
