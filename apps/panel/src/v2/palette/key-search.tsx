import { useMemo } from 'react';
import { Outlet, useParams } from 'react-router-dom';
import { useKeySearchSource } from '@/v2/data/keys';
import { useActiveTranslationRun } from '@/v2/pages/keys/translate/use-active-translation-run';
import { useKeysBadge } from '../shell/shell-context';
import { paths } from '../shell/nav';
import { usePaletteSource, type PaletteSource } from './palette-registry';

/** `paywall.cta.start_trial` as the board draws it: the first segment dimmed, the rest strong. */
export function splitKeyName(name: string): { prefix: string; label: string } {
  const dot = name.indexOf('.');
  return dot <= 0 || dot === name.length - 1
    ? { prefix: '', label: name }
    : { prefix: name.slice(0, dot + 1), label: name.slice(dot + 1) };
}

/**
 * The project route's layout element, for the two project-scoped things the shell shows:
 *
 * - lane B's key search (`v2/data/keys.ts`) as the palette's Keys group. Enter opens the key in
 *   the table; ⌘Enter opens it in focus mode.
 * - lane E's running-translation count (`useActiveTranslationRun().runningCount`) as the sidebar
 *   Keys badge, on every project page, so "Keep working, notify me" stays visible elsewhere.
 *
 * Both hooks read `:project` from the route, which the shell (a layout above it) cannot see.
 */
export function ProjectScope() {
  const { ws = '', project = '' } = useParams();
  useKeysBadge(useActiveTranslationRun(project).runningCount);
  const { projectId, search } = useKeySearchSource();
  const source = useMemo<PaletteSource | null>(() => {
    if (projectId === null || ws === '') return null;
    return {
      id: 'keys',
      group: 'Keys',
      search: (query) =>
        search(query, 6).map((result) => {
          const { prefix, label } = splitKeyName(result.name);
          const key = encodeURIComponent(result.id);
          return {
            id: result.id,
            prefix,
            label,
            meta: result.source,
            mono: true,
            perform: ({ navigate }) => navigate(`${paths.keys(ws, projectId)}?key=${key}`),
            performAlt: ({ navigate }) => navigate(`${paths.focus(ws, projectId)}?key=${key}`),
          };
        }),
    };
  }, [projectId, search, ws]);
  usePaletteSource(source);
  return <Outlet />;
}
