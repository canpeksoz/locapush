/**
 * The small pieces of context the flow reads without taking them as props, so that its public
 * props stay exactly Keys' `TranslateEntry` shape.
 */

import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { Firestore } from 'firebase/firestore';
import { AuthContext } from '@/auth/auth-context';
import { fetchProject, retryProjectRead } from '@/lib/projects';
import { ToastContext, type ToastApi } from '@/ui/toast-context';

/** The project of the current route: `/w/:ws/p/:project/...` (v2) or `/p/:projectId/...` (old). */
export function useRouteProjectId(): string {
  const params = useParams();
  return params.project ?? params.projectId ?? '';
}

/** Where "Connect Claude" goes: the project's settings, in whichever route table is mounted. */
export function useSettingsHref(projectId: string): string {
  const { ws } = useParams();
  return ws === undefined ? `/p/${projectId}/settings` : `/w/${ws}/p/${projectId}/settings`;
}

/** Toasts when a `ToastProvider` is mounted; `null` lets a caller fall back to inline text. */
export function useOptionalToast(): ToastApi | null {
  return useContext(ToastContext);
}

export function useUid(): string {
  return useContext(AuthContext)?.user?.uid ?? '';
}

/** The project document, from the cache entry the shell already fills (`['project', id]`). */
export function useFlowProject(db: Firestore, projectId: string) {
  return useQuery({
    queryKey: ['project', projectId],
    queryFn: () => fetchProject(db, projectId),
    retry: retryProjectRead,
    enabled: projectId !== '',
  });
}
