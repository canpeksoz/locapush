import { Menu as MenuIcon, Search as SearchIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { NEVER_PUBLISHED_VERSION, type ProjectDoc } from '@locapush/shared';
import { Button, Dot } from '@/ui';
import { paths } from './nav';
import { useShell } from './shell-context';
import { useTopbarOptions } from './topbar-context';
import { ROLE_CANNOT_PUBLISH } from '../pages/releases/model';

export type ReleaseStateKind = 'draft' | 'pending' | 'live';

export interface ReleaseState {
  kind: ReleaseStateKind;
  text: string;
}

/**
 * The topbar's release state text (KeysSimple board: "● 12 changes not published"; guideline
 * section 4: `● Live v8`, `● Draft`).
 *
 * The count is the old Publish screen's number exactly -- `unpublishedChangeCount`, a `count()`
 * over keys with `dirty == true` -- so the unit is KEYS touched since the last publish, and the two
 * UIs never disagree. Never published wins over a count, as in the old status pill: everything in
 * such a project is unpublished, so the count would be true and say nothing.
 */
export function releaseState(
  project: Pick<ProjectDoc, 'publishedVersion'>,
  unpublished: number | undefined,
): ReleaseState | null {
  if (project.publishedVersion === NEVER_PUBLISHED_VERSION) return { kind: 'draft', text: 'Draft' };
  if (unpublished === undefined) return null;
  if (unpublished > 0) {
    return {
      kind: 'pending',
      text: `${new Intl.NumberFormat('en').format(unpublished)} ${unpublished === 1 ? 'change' : 'changes'} not published`,
    };
  }
  return { kind: 'live', text: `Live v${project.publishedVersion}` };
}

const DOT_TONE = { draft: 'faint', pending: 'warning', live: 'success' } as const;

export interface TopbarProps {
  /** Shown when the page sets no title through `useTopbar`. */
  fallbackTitle: string;
  ws: string;
  projectId?: string | undefined;
  project?: ProjectDoc | undefined;
  unpublished?: number | undefined;
  /** False hides nothing but disables Publish and says why (Translator, Viewer). */
  canPublish: boolean;
}

/**
 * The 52px topbar: the page title, the page's actions, and on every project page the release
 * state and the Publish button (guideline section 4, "Publish CTA is on every project page").
 *
 * PUBLISH NAVIGATES, IT DOES NOT PUBLISH. The button opens the Releases page, where the review and
 * the `publishRelease` call live. Publish semantics (immutable versions, the "nothing changed"
 * guard) therefore stay in exactly one place.
 */
export function Topbar({
  fallbackTitle,
  ws,
  projectId,
  project,
  unpublished,
  canPublish,
}: TopbarProps) {
  const options = useTopbarOptions();
  const { setDrawerOpen, setPaletteOpen } = useShell();
  const state = project ? releaseState(project, unpublished) : null;

  return (
    <header className="bg-card border-border flex h-[52px] shrink-0 items-center gap-3 border-b px-4 lg:px-6">
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-label="Open navigation"
        className="lg:hidden"
        onClick={() => setDrawerOpen(true)}
      >
        <MenuIcon aria-hidden="true" />
      </Button>
      <h1 className="m-0 min-w-0 truncate text-[16px] leading-6 font-semibold">
        {options?.title ?? fallbackTitle}
      </h1>
      <div className="flex-1" />
      {options?.actions != null && <div className="flex items-center gap-2">{options.actions}</div>}
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-label="Search (⌘K)"
        onClick={() => setPaletteOpen(true)}
      >
        <SearchIcon aria-hidden="true" />
      </Button>
      {projectId !== undefined && state !== null && (
        <span
          data-slot="release-state"
          data-state={state.kind}
          className="text-muted-foreground hidden items-center gap-1.5 text-[12px] whitespace-nowrap sm:inline-flex"
        >
          <Dot tone={DOT_TONE[state.kind]} />
          {state.text}
        </span>
      )}
      {projectId !== undefined &&
        (canPublish ? (
          <Button asChild variant="primary" size="sm">
            <Link to={paths.releases(ws, projectId)}>Publish</Link>
          </Button>
        ) : (
          <Button variant="primary" size="sm" disabled title={ROLE_CANNOT_PUBLISH}>
            Publish
          </Button>
        ))}
    </header>
  );
}
