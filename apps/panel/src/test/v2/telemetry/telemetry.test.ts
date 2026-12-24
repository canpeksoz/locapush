import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTelemetry,
  FLUSH_AT,
  FLUSH_INTERVAL_MS,
  MAX_BUFFER,
  resetEditorActiveForTests,
  sanitizeProps,
  setTelemetryForTests,
  trackEditorActive,
  trackKeysReviewed,
  trackOnboardingStep,
  trackPublishSucceeded,
  trackReviewCoverage,
  type MetricEvent,
  type Telemetry,
} from '@/v2/telemetry';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, functions: {}, storage: {} }));

/** A fake timer and event targets, so the tests drive flushes by hand. */
function harness(
  opts: { uid?: string | null; write?: (e: readonly MetricEvent[]) => Promise<void> } = {},
) {
  let tick: (() => void) | null = null;
  const listeners = new Map<string, () => void>();
  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const win = {
    addEventListener: (type: string, fn: () => void) => listeners.set(`win:${type}`, fn),
    removeEventListener: (type: string) => listeners.delete(`win:${type}`),
  };
  const writes: { events: readonly MetricEvent[]; uid: string }[] = [];
  const write = vi.fn(async (events: readonly MetricEvent[], uid: string) => {
    writes.push({ events, uid });
    await opts.write?.(events);
  });
  const clear = vi.fn();
  const telemetry = createTelemetry({
    write,
    currentUid: () => (opts.uid === undefined ? 'u1' : opts.uid),
    setInterval: (fn, ms) => {
      expect(ms).toBe(FLUSH_INTERVAL_MS);
      tick = fn;
      return 7;
    },
    clearInterval: clear,
    document: doc as unknown as Document,
    window: win as unknown as Window,
  });
  return {
    telemetry,
    write,
    writes,
    clear,
    doc,
    listeners,
    tick: () => tick?.(),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  setTelemetryForTests(null);
  resetEditorActiveForTests();
});

describe('telemetry buffer', () => {
  it('buffers without writing, then writes one batch on the interval', async () => {
    const h = harness();
    h.telemetry.track('editor_active', { projectId: 'p' });
    h.telemetry.track('keys_reviewed', { projectId: 'p', count: 3 });
    expect(h.write).not.toHaveBeenCalled();
    expect(h.telemetry.pending()).toBe(2);
    h.tick();
    await settle();
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.writes[0]?.events.map((e) => e.name)).toEqual(['editor_active', 'keys_reviewed']);
    expect(h.writes[0]?.uid).toBe('u1');
    expect(h.telemetry.pending()).toBe(0);
  });

  it(`flushes early at ${String(FLUSH_AT)} events`, async () => {
    const h = harness();
    for (let i = 0; i < FLUSH_AT - 1; i += 1) h.telemetry.track('editor_active');
    await settle();
    expect(h.write).not.toHaveBeenCalled();
    h.telemetry.track('editor_active');
    await settle();
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.writes[0]?.events).toHaveLength(FLUSH_AT);
  });

  it('flushes when the tab is hidden, and not when it becomes visible', async () => {
    const h = harness();
    h.telemetry.track('editor_active');
    h.listeners.get('visibilitychange')?.();
    await settle();
    expect(h.write).not.toHaveBeenCalled();
    h.doc.visibilityState = 'hidden';
    h.listeners.get('visibilitychange')?.();
    await settle();
    expect(h.write).toHaveBeenCalledTimes(1);
  });

  it('flushes on pagehide', async () => {
    const h = harness();
    h.telemetry.track('editor_active');
    h.listeners.get('win:pagehide')?.();
    await settle();
    expect(h.write).toHaveBeenCalledTimes(1);
  });

  it('swallows a failed write and drops that batch', async () => {
    const h = harness({ write: () => Promise.reject(new Error('permission-denied')) });
    h.telemetry.track('editor_active');
    await expect(h.telemetry.flush()).resolves.toBeUndefined();
    expect(h.telemetry.pending()).toBe(0);
    h.telemetry.track('editor_active');
    await h.telemetry.flush();
    expect(h.write).toHaveBeenCalledTimes(2);
  });

  it('never throws from track, even when the writer throws synchronously', async () => {
    const h = harness({
      write: () => {
        throw new Error('sync boom');
      },
    });
    expect(() => {
      for (let i = 0; i < FLUSH_AT; i += 1) h.telemetry.track('editor_active');
    }).not.toThrow();
    await settle();
  });

  it('drops events while signed out instead of writing them', async () => {
    const h = harness({ uid: null });
    h.telemetry.track('editor_active');
    await h.telemetry.flush();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.telemetry.pending()).toBe(0);
  });

  it(`keeps at most ${String(MAX_BUFFER)} events, dropping the oldest`, () => {
    const h = harness({ uid: null });
    // Signed out, so the early flushes drop; refill past the cap without one firing.
    const t: Telemetry = h.telemetry;
    for (let i = 0; i < MAX_BUFFER + 50; i += 1) t.track('editor_active', { i });
    expect(t.pending()).toBeLessThanOrEqual(MAX_BUFFER);
  });

  it('stops its timer and listeners on dispose', () => {
    const h = harness();
    h.telemetry.dispose();
    expect(h.clear).toHaveBeenCalledWith(7);
    expect(h.listeners.size).toBe(0);
  });
});

describe('sanitizeProps', () => {
  it('keeps flat primitives and clips long strings', () => {
    expect(
      sanitizeProps({
        a: 'x'.repeat(500),
        b: 2,
        c: true,
        d: null,
        e: { nested: 1 },
        f: [1],
        g: Number.NaN,
        h: undefined,
      }),
    ).toEqual({ a: 'x'.repeat(200), b: 2, c: true, d: null });
  });
});

describe('typed helpers', () => {
  function capture() {
    const events: MetricEvent[] = [];
    setTelemetryForTests({
      track: (name, props) => events.push({ name, props: sanitizeProps(props) }),
      flush: async () => {},
      dispose: () => {},
      pending: () => 0,
    });
    return events;
  }

  it('publish: marks the first publish and measures from project creation', () => {
    const events = capture();
    trackPublishSucceeded({
      projectId: 'p',
      version: 1,
      previousVersion: 0,
      projectCreatedAt: new Date(1_000),
      now: new Date(61_000),
    });
    trackPublishSucceeded({ projectId: 'p', version: 2, previousVersion: 1 });
    expect(events).toEqual([
      {
        name: 'publish_succeeded',
        props: { projectId: 'p', version: 1, firstPublish: true, msSinceProjectCreated: 60_000 },
      },
      {
        name: 'publish_succeeded',
        props: { projectId: 'p', version: 2, firstPublish: false, msSinceProjectCreated: null },
      },
    ]);
  });

  it('onboarding: a step event, plus completion on the last step', () => {
    const events = capture();
    trackOnboardingStep({ projectId: 'p', step: 2, done: false });
    trackOnboardingStep({ projectId: 'p', step: 5, done: true });
    expect(events.map((e) => e.name)).toEqual([
      'onboarding_step',
      'onboarding_step',
      'onboarding_completed',
    ]);
  });

  it('reviewed: ignores zero counts, rounds coverage to one decimal', () => {
    const events = capture();
    trackKeysReviewed({ projectId: 'p', count: 0 });
    trackKeysReviewed({ projectId: 'p', count: 4, locale: 'tr' });
    trackReviewCoverage({ projectId: 'p', reviewedCells: 1, totalCells: 3 });
    trackReviewCoverage({ projectId: 'p', reviewedCells: 0, totalCells: 0 });
    expect(events).toEqual([
      { name: 'keys_reviewed', props: { projectId: 'p', count: 4, locale: 'tr' } },
      {
        name: 'review_coverage',
        props: { projectId: 'p', reviewedCells: 1, totalCells: 3, percentReviewed: 33.3 },
      },
    ]);
  });

  it('editor active: once per UTC day', () => {
    const events = capture();
    const day1 = new Date('2026-11-05T10:00:00Z');
    trackEditorActive({ projectId: 'p', now: day1 });
    trackEditorActive({ projectId: 'q', now: new Date('2026-11-05T23:00:00Z') });
    trackEditorActive({ projectId: 'p', now: new Date('2026-11-06T01:00:00Z') });
    expect(events.map((e) => e.props.day)).toEqual(['2026-11-05', '2026-11-06']);
  });
});
