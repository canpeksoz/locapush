import { createContext, useContext } from 'react';
import type { ProjectDoc } from '@locapush/shared';

/**
 * Everything a screen inside a project needs, provided once by the project
 * shell so no screen re-reads the project document.
 *
 * `visibleLocales` lives here rather than in the keys grid because it is a
 * property of the whole project view: the grid renders those columns, and the
 * status chips and coverage percentages are computed over exactly them (a key's
 * chip status is the worst status across the VISIBLE target locales, so the two
 * cannot be allowed to disagree). The design shows one or two at a time and
 * never all 55.
 */
export interface ProjectValue {
  projectId: string;
  project: ProjectDoc;
  /** One or two target locales, in the order the grid shows their columns. */
  visibleLocales: string[];
  setVisibleLocales: (locales: string[]) => void;
}

export const ProjectContext = createContext<ProjectValue | null>(null);

export function useProject(): ProjectValue {
  const value = useContext(ProjectContext);
  if (value === null) {
    throw new Error('useProject must be used inside a project route.');
  }
  return value;
}
