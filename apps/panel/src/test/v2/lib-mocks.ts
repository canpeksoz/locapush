/**
 * The `src/lib` functions the v2 shell calls, as mocks with default answers. A test file wires
 * them in with:
 *
 *   vi.mock('@/lib/firebase', () => FIREBASE_STUB);
 *   vi.mock('@/lib/projects', async (orig) => ({ ...(await orig()), ...(await import('./lib-mocks')).projectsMock }));
 *   vi.mock('@/lib/workspace-home', async (orig) => ({ ...(await orig()), ...(await import('./lib-mocks')).workspaceMock }));
 *   vi.mock('@/lib/team', ...teamMock) and vi.mock('@/v2/telemetry', ...telemetryMock) likewise.
 *
 * and calls `resetLibMocks()` in `beforeEach`. Nothing here reaches Firebase.
 */

import { vi } from 'vitest';
import type { ProjectDoc, WorkspaceRole } from '@locapush/shared';
import type { ProjectListItem } from '@/lib/projects';
import type { ActivityItem, WorkspaceSummary } from '@/lib/workspace-home';
import { LOOP, COBALT } from './fixtures';

export const projectsMock = {
  fetchProjects: vi.fn<(db: unknown, uid: string) => Promise<ProjectListItem[]>>(),
  fetchProjectListItem: vi.fn<(db: unknown, id: string) => Promise<ProjectListItem>>(),
  fetchProject: vi.fn<(db: unknown, id: string) => Promise<ProjectDoc>>(),
  unpublishedChangeCount: vi.fn<(db: unknown, id: string) => Promise<number>>(),
  deprecatedKeyCount: vi.fn<(db: unknown, id: string) => Promise<number>>(),
  updateProjectOnboarding:
    vi.fn<
      (db: unknown, id: string, onboarding: { step: number; done: boolean }) => Promise<void>
    >(),
  createProject: vi.fn<(db: unknown, input: unknown) => Promise<string>>(),
};

export const workspaceMock = {
  fetchWorkspace: vi.fn<(db: unknown, ws: string) => Promise<WorkspaceSummary | null>>(),
  fetchMyWorkspaceIds: vi.fn<(db: unknown, uid: string) => Promise<string[]>>(),
  fetchMyWorkspaceRole:
    vi.fn<(db: unknown, ws: string, uid: string) => Promise<WorkspaceRole | null>>(),
  fetchMyWorkspaceLocales: vi.fn<(db: unknown, ws: string, uid: string) => Promise<string[]>>(),
  fetchActivity: vi.fn<(db: unknown, ws: string) => Promise<ActivityItem[]>>(),
  acceptPendingInvites: vi.fn<(functions: unknown) => Promise<number>>(),
  stampLastActive: vi.fn<(db: unknown, ws: string, uid: string) => Promise<void>>(),
};

/** `lib/team.ts`: lane D's workspace project list, which the shell reuses. */
export const teamMock = {
  fetchWorkspaceProjectUsage: vi.fn<
    (
      db: unknown,
      ws: string,
    ) => Promise<
      {
        id: string;
        name: string;
        keyCount: number;
        locales: string[];
        sourceLocale: string;
        mtUsage: undefined;
      }[]
    >
  >(),
};

/** `v2/telemetry`, every call site the shell and the wizard make. */
export const telemetryMock = {
  trackPublishSucceeded: vi.fn(),
  trackOnboardingStep: vi.fn(),
  trackEditorActive: vi.fn(),
  trackKeysReviewed: vi.fn(),
  trackReviewCoverage: vi.fn(),
  track: vi.fn(),
};

export const FIREBASE_STUB = { app: {}, auth: {}, db: {}, storage: {}, functions: {} };

export function resetLibMocks(): void {
  const all = { ...projectsMock, ...workspaceMock };
  for (const fn of Object.values(all)) fn.mockReset();
  const byId = new Map([COBALT, LOOP].map((item) => [item.id, item]));
  projectsMock.fetchProjects.mockResolvedValue([LOOP, COBALT]);
  projectsMock.fetchProjectListItem.mockImplementation((_db, id) => {
    const item = byId.get(id);
    return item === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(item);
  });
  teamMock.fetchWorkspaceProjectUsage.mockResolvedValue([]);
  for (const fn of Object.values(telemetryMock)) fn.mockReset();
  projectsMock.fetchProject.mockImplementation((_db, id) => {
    const item = byId.get(id);
    return item === undefined
      ? Promise.reject(new Error('missing'))
      : Promise.resolve(item.project);
  });
  projectsMock.unpublishedChangeCount.mockImplementation((_db, id) =>
    Promise.resolve(byId.get(id)?.unpublishedCount ?? 0),
  );
  projectsMock.deprecatedKeyCount.mockResolvedValue(0);
  projectsMock.updateProjectOnboarding.mockResolvedValue(undefined);
  projectsMock.createProject.mockResolvedValue('new-project');
  workspaceMock.fetchWorkspace.mockResolvedValue(null);
  workspaceMock.fetchMyWorkspaceIds.mockResolvedValue(['operator']);
  // A member by default, with the least a member can do. It used to be `null` (no membership),
  // which the shell treated as a Viewer; since 2026-11-11 no membership shows the
  // "You're not a member" page instead, and a test that wants that says so itself.
  workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('viewer');
  workspaceMock.fetchMyWorkspaceLocales.mockResolvedValue([]);
  workspaceMock.fetchActivity.mockResolvedValue([]);
  workspaceMock.acceptPendingInvites.mockResolvedValue(0);
  workspaceMock.stampLastActive.mockResolvedValue(undefined);
}
