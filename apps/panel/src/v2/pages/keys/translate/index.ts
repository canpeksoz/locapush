/**
 * Bulk translate (M4 front end). Keys v2 renders `BulkTranslateFlow` in place of its
 * `TranslateEntry` placeholder and `TranslationResultBar` once on the page; the shell's sidebar
 * reads `useActiveTranslationRun(projectId).runningCount` for the Keys badge.
 */
export { BulkTranslateFlow, type BulkTranslateFlowProps } from './BulkTranslateFlow';
export { TranslationResultBar, type TranslationResultBarProps } from './TranslationResultBar';
export {
  useActiveTranslationRun,
  type ActiveTranslationRunState,
} from './use-active-translation-run';
export { cellId as justTranslatedCellId } from './plan';
