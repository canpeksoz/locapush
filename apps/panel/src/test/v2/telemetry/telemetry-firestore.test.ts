/**
 * The default writer, against a mocked Firestore: the document it writes must be exactly what
 * `firestore.rules` admits on `metrics/{id}` — keys `name`, `props`, `at` only, and `at` the server
 * timestamp sentinel (the rule demands `at == request.time`, so a client date is refused).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => {
  const sets: { ref: unknown; data: Record<string, unknown> }[] = [];
  const commit = vi.fn(async () => {});
  return {
    sets,
    commit,
    writeBatch: vi.fn(() => ({
      set: (ref: unknown, data: Record<string, unknown>) => sets.push({ ref, data }),
      commit,
    })),
    collection: vi.fn((_db: unknown, path: string) => ({ path })),
    doc: vi.fn((parent: { path: string }) => ({ path: `${parent.path}/auto` })),
    serverTimestamp: vi.fn(() => '<server-timestamp>'),
  };
});
const authState = vi.hoisted((): { currentUser: { uid: string } | null } => ({
  currentUser: { uid: 'u-42' },
}));

vi.mock('firebase/firestore', () => fs);
vi.mock('@/lib/firebase', () => ({ app: {}, db: {}, functions: {}, storage: {}, auth: authState }));

import { setTelemetryForTests, track } from '@/v2/telemetry';
import { FLUSH_AT } from '@/v2/telemetry/telemetry';

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => {
  setTelemetryForTests(null);
  fs.sets.length = 0;
  vi.clearAllMocks();
});

describe('default telemetry writer', () => {
  it('writes one metrics document per event, shaped as the rules require, in one batch', async () => {
    for (let i = 0; i < FLUSH_AT; i += 1) track('editor_active', { projectId: 'cobalt', i });
    await settle();
    expect(fs.writeBatch).toHaveBeenCalledTimes(1);
    expect(fs.commit).toHaveBeenCalledTimes(1);
    expect(fs.sets).toHaveLength(FLUSH_AT);
    const first = fs.sets[0];
    expect(first?.ref).toEqual({ path: 'metrics/auto' });
    expect(Object.keys(first?.data ?? {}).sort()).toEqual(['at', 'name', 'props']);
    expect(first?.data).toEqual({
      name: 'editor_active',
      props: { projectId: 'cobalt', i: 0, uid: 'u-42' },
      at: '<server-timestamp>',
    });
  });

  it('writes nothing while signed out', async () => {
    authState.currentUser = null;
    for (let i = 0; i < FLUSH_AT; i += 1) track('editor_active');
    await settle();
    expect(fs.writeBatch).not.toHaveBeenCalled();
    authState.currentUser = { uid: 'u-42' };
  });

  it('swallows a refused commit', async () => {
    fs.commit.mockRejectedValueOnce(new Error('permission-denied'));
    for (let i = 0; i < FLUSH_AT; i += 1) track('editor_active');
    await settle();
    expect(fs.commit).toHaveBeenCalledTimes(1);
  });
});
