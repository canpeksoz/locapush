/**
 * The inline cell editor's keyboard contract, shared by the old grid's `CellEditor` and the
 * redesigned table's cell editor (M3).
 *
 * `↵ save · esc cancel · ⇥ next cell` (and shift-tab back) is a promise both editors make in
 * writing, so the mapping from a keystroke to what it means lives once. Shift+Enter is NOT a save:
 * it is the newline a translation sometimes needs.
 */

export type EditorKeyAction =
  { kind: 'save' } | { kind: 'cancel' } | { kind: 'advance'; direction: 1 | -1 };

export function editorKeyAction(event: { key: string; shiftKey: boolean }): EditorKeyAction | null {
  if (event.key === 'Enter' && !event.shiftKey) return { kind: 'save' };
  if (event.key === 'Escape') return { kind: 'cancel' };
  if (event.key === 'Tab') return { kind: 'advance', direction: event.shiftKey ? -1 : 1 };
  return null;
}
