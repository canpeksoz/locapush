/** Fixtures for the v2 shell tests. No app imports here: `lib-mocks.ts` reads it from inside mock factories. */

import type { ProjectDoc } from '@locapush/shared';
import type { ProjectListItem } from '@/lib/projects';

export const USER = {
  uid: 'u-can',
  displayName: 'Cem Pekoz',
  email: 'cem@locapush.com',
  emailVerified: true,
};

const ts = { seconds: 1_760_000_000, nanoseconds: 0 };

export function projectDoc(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    name: 'Cobalt',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr', 'es', 'de'],
    rtlLocales: [],
    memberUids: [USER.uid],
    keyCount: 544,
    publishedVersion: 8,
    draftDirty: true,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

export const COBALT: ProjectListItem = {
  id: 'cobalt',
  project: projectDoc(),
  unpublishedCount: 12,
  publishedAt: new Date('2026-10-09T12:00:00Z'),
};

export const LOOP: ProjectListItem = {
  id: 'loop',
  project: projectDoc({
    name: 'Loop',
    locales: [],
    keyCount: 0,
    publishedVersion: 0,
    draftDirty: false,
  }),
  unpublishedCount: 0,
  publishedAt: null,
};
