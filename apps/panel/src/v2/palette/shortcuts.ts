/**
 * The shortcuts sheet's content (Palette artboard, `view="shortcuts"`, PDF p39-40), verbatim, and
 * the shell's global key handler, minus two rows nothing handles (below).
 *
 * WHICH KEYS THE SHELL OWNS: `⌘K`/`Ctrl+K` (palette), `?` (this sheet), `[` (sidebar rail), `⌘P`
 * (review and publish), and the `G` chords. Everything else in the sheet belongs to a page (Keys:
 * `N`, `↵`, `⇥`, `/`, `T`; Focus: `J`, `K`, `⌘↵`) and is not handled here, so a page's own
 * handler sees those keys untouched -- that is how the old shortcuts keep working.
 *
 * NOT LISTED, on the product ruling of 2026-11-09 (docs/DECISIONS.md): the artboard's `X` (select row)
 * and `⌥1` (use suggestion). Nothing ever handled either key, so the sheet promised two shortcuts
 * that did nothing. A row goes back here in the same commit as the handler that makes it true.
 */

export interface ShortcutGroup {
  title: string;
  items: { label: string; keys: string }[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'Anywhere',
    items: [
      { label: 'Command menu', keys: '⌘K' },
      { label: 'Search', keys: '/' },
      { label: 'Toggle sidebar', keys: '[' },
      { label: 'Shortcuts', keys: '?' },
    ],
  },
  {
    title: 'Keys table',
    items: [
      { label: 'New key', keys: 'N' },
      { label: 'Edit cell', keys: '↵' },
      { label: 'Next cell', keys: '⇥' },
    ],
  },
  {
    title: 'Focus mode',
    items: [
      { label: 'Next string', keys: 'J' },
      { label: 'Previous string', keys: 'K' },
      { label: 'Mark reviewed and next', keys: '⌘↵' },
    ],
  },
  {
    title: 'Publishing',
    items: [
      { label: 'Review and publish', keys: '⌘P' },
      { label: 'Go to releases', keys: 'G R' },
      { label: 'Go to overview', keys: 'G O' },
      { label: 'Go to keys', keys: 'G K' },
    ],
  },
];

/** True when the key event comes from somewhere the user is typing. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(type);
  }
  return target.getAttribute('role') === 'textbox';
}

export type ShellCommand =
  | { kind: 'palette' }
  | { kind: 'shortcuts' }
  | { kind: 'rail' }
  | { kind: 'publish' }
  | { kind: 'go'; section: 'releases' | 'overview' | 'keys' };

/** How long the second key of a `G` chord may follow the first. */
export const CHORD_MS = 1200;

const CHORDS: Record<string, 'releases' | 'overview' | 'keys'> = {
  r: 'releases',
  o: 'overview',
  k: 'keys',
};

/**
 * Map one keydown to a shell command, or `null` to leave it alone. `chordStartedAt` is when the
 * last bare `g` was pressed (or null); the caller keeps it and clears it on any other key.
 */
export function commandFor(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>,
  chordStartedAt: number | null,
  now: number,
): ShellCommand | 'chord-start' | null {
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  if (mod && !event.altKey && key === 'k') return { kind: 'palette' };
  if (isTypingTarget(event.target)) return null;
  if (mod && !event.altKey && key === 'p') return { kind: 'publish' };
  if (mod || event.altKey) return null;
  if (chordStartedAt !== null && now - chordStartedAt <= CHORD_MS && key in CHORDS) {
    return { kind: 'go', section: CHORDS[key]! };
  }
  if (event.key === '?') return { kind: 'shortcuts' };
  if (event.key === '[') return { kind: 'rail' };
  if (key === 'g') return 'chord-start';
  return null;
}
