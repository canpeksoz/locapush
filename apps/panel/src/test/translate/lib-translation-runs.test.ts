/**
 * `lib/translation-runs.ts` (wire narrowing, the run call's deadline, refusals) and the
 * `lib/projects.ts` fix that lets the panel see a project's engine order at all.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const fns = vi.hoisted(() => ({ httpsCallable: vi.fn(), call: vi.fn() }));
const fs = vi.hoisted(() => ({ getDoc: vi.fn(), doc: vi.fn(), collection: vi.fn() }));

vi.mock('firebase/functions', () => ({ httpsCallable: fns.httpsCallable }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: fs.getDoc,
  doc: fs.doc,
}));

import {
  estimateTranslation,
  RUN_CALL_TIMEOUT_MS,
  runBulkTranslation,
  runIsSettled,
  stopTranslationRun,
  toTranslationRunDoc,
  translationRunRefusal,
  undoTranslationRun,
} from '@/lib/translation-runs';
import { fetchProject } from '@/lib/projects';

const functions = {} as never;

beforeEach(() => {
  fns.httpsCallable.mockReset();
  fns.call.mockReset();
  fns.httpsCallable.mockReturnValue(fns.call);
});

describe('the callables', () => {
  it('runBulkTranslation waits past the function timeout, not the SDK default 70 s', async () => {
    fns.call.mockResolvedValue({ data: { runId: 'r', status: 'done', total: 3, done: 3 } });
    const result = await runBulkTranslation(functions, {
      projectId: 'p',
      locales: ['tr'],
      mode: 'missing',
      runId: 'r',
    });
    expect(fns.httpsCallable).toHaveBeenCalledWith(functions, 'runBulkTranslation', {
      timeout: RUN_CALL_TIMEOUT_MS,
    });
    expect(RUN_CALL_TIMEOUT_MS).toBeGreaterThan(540_000);
    expect(result).toEqual({
      runId: 'r',
      status: 'done',
      total: 3,
      done: 3,
      skipped: 0,
      failed: 0,
    });
  });

  it('estimateTranslation narrows a moved or garbage response to zeros', async () => {
    fns.call.mockResolvedValue({
      data: { cells: 'many', byMode: { missing: 4, everything: NaN } },
    });
    const result = await estimateTranslation(functions, {
      projectId: 'p',
      locales: 'all',
      mode: 'missing',
    });
    expect(fns.httpsCallable).toHaveBeenCalledWith(functions, 'estimateTranslation');
    expect(result.cells).toBe(0);
    expect(result.byMode).toEqual({
      missing: 4,
      missingAndAuto: 0,
      everything: 0,
      everythingReviewed: 0,
    });
  });

  it('stop and undo call their own callables with project and run', async () => {
    fns.call.mockResolvedValue({ data: { stopped: true, status: 'stopped', cancelled: 5 } });
    expect(await stopTranslationRun(functions, 'p', 'r')).toEqual({
      stopped: true,
      status: 'stopped',
      cancelled: 5,
    });
    expect(fns.httpsCallable).toHaveBeenLastCalledWith(functions, 'stopTranslationRun');
    expect(fns.call).toHaveBeenLastCalledWith({ projectId: 'p', runId: 'r' });

    fns.call.mockResolvedValue({ data: { restored: 7 } });
    expect(await undoTranslationRun(functions, 'p', 'r')).toEqual({ restored: 7, kept: 0 });
    expect(fns.httpsCallable).toHaveBeenLastCalledWith(functions, 'undoTranslationRun');
  });

  it('reads a refusal structurally: code without prefix, reason from details', () => {
    expect(
      translationRunRefusal({
        code: 'functions/failed-precondition',
        details: { reason: 'published-since' },
      }),
    ).toEqual({ code: 'failed-precondition', reason: 'published-since' });
    expect(translationRunRefusal(new TypeError('boom'))).toEqual({
      code: undefined,
      reason: undefined,
    });
  });
});

describe('the run document', () => {
  it('is total: unknown status reads as running, counters default to 0', () => {
    const run = toTranslationRunDoc({
      status: 'exploded',
      total: 4,
      perLocale: { tr: { done: 2 } },
    });
    expect(run.status).toBe('running');
    expect(run.done).toBe(0);
    expect(run.perLocale.tr).toEqual({ total: 0, done: 2, skipped: 0, failed: 0 });
    expect(run.scope).toEqual({ locales: [], mode: 'missing', overwriteReviewed: false });
  });

  it('settles when done + skipped + failed reaches total', () => {
    expect(runIsSettled({ total: 9, done: 7, skipped: 2, failed: 0 })).toBe(true);
    expect(runIsSettled({ total: 9, done: 6, skipped: 2, failed: 0 })).toBe(false);
  });
});

describe('lib/projects keeps the engine order and usage (fixed by lane C, guarded here too)', () => {
  it('a stored mtProviderChain and mtUsage survive the parse; junk engines are dropped', async () => {
    fs.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({
        name: 'Cobalt',
        sourceLocale: 'en',
        mtProviderChain: ['deepl', 'bogus', 'google'],
        mtUsage: { '2026-11#google#default': { cells: 3, charactersSent: 120 } },
      }),
    });
    const project = await fetchProject({} as never, 'p');
    expect(project.mtProviderChain).toEqual(['deepl', 'google']);
    expect(project.mtUsage?.['2026-11#google#default']).toMatchObject({
      cells: 3,
      charactersSent: 120,
    });
  });

  it('a project without them stays without them', async () => {
    fs.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ name: 'X' }) });
    const project = await fetchProject({} as never, 'p');
    expect('mtProviderChain' in project).toBe(false);
    expect('mtUsage' in project).toBe(false);
  });
});
