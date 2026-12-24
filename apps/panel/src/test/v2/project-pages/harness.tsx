/**
 * Shared fixtures for the lane-C page tests. The pages read data only through `@/v2/data/project`
 * and `@/v2/data/releases`; each test file `vi.mock`s both with the fakes built here, so nothing
 * touches Firebase.
 */

import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import type { ProjectDoc, TranslationStatus } from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';
import type { ReleaseRecord } from '@/routes/publish/releases';
import type { ResolvedTheme } from '@/theme/theme';
import { renderInTheme } from '../../ui/helpers';

export const PROJECT_ID = 'p1';

export function makeProject(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    name: 'Cobalt',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr', 'de'],
    rtlLocales: [],
    memberUids: ['u1'],
    keyCount: 3,
    publishedVersion: 3,
    draftDirty: false,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: { seconds: 0, nanoseconds: 0 },
    updatedAt: { seconds: 0, nanoseconds: 0 },
    ...overrides,
  };
}

export function makeKey(
  name: string,
  values: Record<string, string>,
  overrides: Partial<KeyRecord> = {},
): KeyRecord {
  const status: Record<string, TranslationStatus> = {};
  for (const [locale, text] of Object.entries(values)) {
    status[locale] = locale === 'en' ? 'source' : text === '' ? 'empty' : 'machine';
  }
  return {
    id: name,
    name,
    namespace: name.includes('.') ? name.slice(0, name.indexOf('.')) : '',
    description: '',
    tags: [],
    type: 'text',
    placeholders: [],
    translations: values,
    status,
    dirty: false,
    updatedBy: 'u1',
    ...overrides,
  };
}

export function release(version: number, overrides: Partial<ReleaseRecord> = {}): ReleaseRecord {
  return {
    id: String(version).padStart(6, '0'),
    version,
    publishedAt: new Date(Date.now() - (10 - version) * 86_400_000),
    publishedBy: 'u1',
    keyCount: 3,
    locales: ['en', 'tr', 'de'],
    diff: { added: version, changed: 1, removed: 0 },
    note: `note ${String(version)}`,
    rolledBackTo: null,
    ...overrides,
  };
}

export function query<T>(data: T | undefined, error: Error | null = null) {
  return { data, error, isPending: data === undefined && error === null };
}

export function mutation<T = unknown>(overrides: Record<string, unknown> = {}) {
  return {
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    error: null,
    data: undefined as T | undefined,
    ...overrides,
  };
}

/** Render a page at `path` under the project route `pattern`, in one theme. */
export function renderPage(
  page: ReactElement,
  { path, pattern, theme = 'light' }: { path: string; pattern: string; theme?: ResolvedTheme },
) {
  return renderInTheme(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={pattern} element={page} />
      </Routes>
    </MemoryRouter>,
    theme,
  );
}

/** Text a person can read, with collapsed "Technical details" left closed. */
export const FORBIDDEN_COPY =
  /Secret Manager|service account|functions:secrets|\bPAT\b|ls-remote|bundle manifest|\bworker\b|\bchain\b|routing|Unroutable|Loading\.\.\.|FUNCTIONS_REGION/i;

/** Every forbidden term in `node`s text, so a failure names the word. */
export function forbiddenIn(node: Element): string[] {
  return node.textContent.match(new RegExp(FORBIDDEN_COPY.source, 'gi')) ?? [];
}
