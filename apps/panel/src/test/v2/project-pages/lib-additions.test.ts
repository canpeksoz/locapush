import { beforeEach, describe, expect, it, vi } from 'vitest';

const firestore = vi.hoisted(() => ({
  addDoc: vi.fn(() => Promise.resolve({ id: 'w1' })),
  collection: vi.fn((_db: unknown, name: string) => ({ path: name })),
  serverTimestamp: vi.fn(() => 'SERVER_TIME'),
  deleteField: vi.fn(() => 'DELETE_FIELD'),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  updateDoc: vi.fn(() => Promise.resolve()),
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return { ...actual, ...firestore };
});

const { parseProject, writeProjectArchived } = await import('@/lib/projects');
const { joinWaitlist } = await import('@/lib/waitlist');

describe('parseProject', () => {
  it('carries the engine order and the usage map through', () => {
    const project = parseProject({
      name: 'Cobalt',
      mtProviderChain: ['deepl', 'nonsense', 'claude'],
      mtUsage: { '2026-11#claude#claude-sonnet-5': { inputTokens: 1 } },
    });
    expect(project.mtProviderChain).toEqual(['deepl', 'claude']);
    expect(project.mtUsage).toEqual({ '2026-11#claude#claude-sonnet-5': { inputTokens: 1 } });
  });

  it('leaves both absent when the document has neither', () => {
    const project = parseProject({ name: 'Loop' });
    expect('mtProviderChain' in project).toBe(false);
    expect('mtUsage' in project).toBe(false);
  });
});

describe('writeProjectArchived (item 5b)', () => {
  beforeEach(() => {
    firestore.updateDoc.mockClear();
  });

  // The exact shapes `rules-tests/archive.test.ts` proves the archive branch admits.
  it('archives with the server time and the caller, and nothing else', async () => {
    await writeProjectArchived({} as never, { projectId: 'p1', archived: true, uid: 'u1' });
    expect(firestore.updateDoc).toHaveBeenCalledWith(
      { path: 'projects/p1' },
      { archived: true, archivedAt: 'SERVER_TIME', archivedBy: 'u1', updatedAt: 'SERVER_TIME' },
    );
  });

  it('unarchives by removing the time and the archiver', async () => {
    await writeProjectArchived({} as never, { projectId: 'p1', archived: false, uid: 'u1' });
    expect(firestore.updateDoc).toHaveBeenCalledWith(
      { path: 'projects/p1' },
      {
        archived: false,
        archivedAt: 'DELETE_FIELD',
        archivedBy: 'DELETE_FIELD',
        updatedAt: 'SERVER_TIME',
      },
    );
  });
});

describe('joinWaitlist', () => {
  beforeEach(() => {
    firestore.addDoc.mockClear();
  });

  it('writes exactly the three fields the rules allow, with a server time', async () => {
    await joinWaitlist({} as never, { email: 'dev@example.com', platform: 'ios' });
    expect(firestore.addDoc).toHaveBeenCalledWith(
      { path: 'waitlist' },
      { email: 'dev@example.com', platform: 'ios', at: 'SERVER_TIME' },
    );
  });
});
