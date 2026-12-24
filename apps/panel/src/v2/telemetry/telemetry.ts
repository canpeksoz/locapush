/**
 * Product telemetry for the redesign (brief 3.1 "Telemetry", M6 item 3).
 *
 * NO ANALYTICS TOOL EXISTS IN THE PANEL (checked 2026-11-05: no `firebase/analytics`, gtag,
 * PostHog, Mixpanel or Plausible in `apps/panel` or `packages`), and the brief forbids adding a
 * vendor. So events go to the `metrics` Firestore collection, one document per event, which
 * `firestore.rules` admits as create-only for any signed-in user with exactly the fields
 * `{ name, props, at }`, `name` a string of at most 100 characters, `props` a map, and
 * `at == request.time` (so `at` MUST be `serverTimestamp()`; a client clock is refused).
 *
 * THE FOUR METRICS (design/01_UX_AUDIT_AND_SAAS_PLAN.md) and the events that answer them:
 *   - time to first publish     -> `publish_succeeded` with `firstPublish` and `msSinceProjectCreated`
 *   - onboarding completion     -> `onboarding_step` (every step) and `onboarding_completed`
 *   - % reviewed per project    -> `keys_reviewed` (count per action) and `review_coverage` (snapshot)
 *   - weekly active editors     -> `editor_active`, at most once per uid per UTC day per tab
 *
 * NEVER IN THE WAY. `track()` only pushes onto an in-memory buffer and returns. The buffer is
 * written as one batch every {@link FLUSH_INTERVAL_MS}, when it reaches {@link FLUSH_AT}, and when
 * the tab is hidden. A failed write is dropped and never retried, never thrown and never shown:
 * telemetry that can break a publish is worse than no telemetry. Events tracked while signed out
 * are dropped at flush time (the rules would refuse them anyway).
 */

/** Event names. A union so a typo is a compile error, not a silent new metric. */
export type MetricName =
  | 'publish_succeeded'
  | 'onboarding_step'
  | 'onboarding_completed'
  | 'keys_reviewed'
  | 'review_coverage'
  | 'editor_active';

/** What `props` may hold: flat primitives only, so a document never grows a tree by accident. */
export type MetricProps = Record<string, string | number | boolean | null>;

export interface MetricEvent {
  name: MetricName;
  props: MetricProps;
}

export const FLUSH_INTERVAL_MS = 10_000;
/** Flush early once this many events are waiting. */
export const FLUSH_AT = 20;
/** Never hold more than this; the oldest are dropped first. */
export const MAX_BUFFER = 200;
const MAX_PROPS = 20;
const MAX_STRING = 200;

export interface TelemetryDeps {
  /** Write one batch. May throw or reject; the error is swallowed. */
  write: (events: readonly MetricEvent[], uid: string) => Promise<void>;
  /** The signed-in uid, or null. Read at flush time; may be async (the Firebase module loads lazily). */
  currentUid: () => string | null | Promise<string | null>;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  /** Where to listen for `visibilitychange` / `pagehide`; omit outside a browser. */
  document?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
  window?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

export interface Telemetry {
  track: (name: MetricName, props?: Record<string, unknown>) => void;
  /** Write whatever is buffered now. Resolves when the write settles; never rejects. */
  flush: () => Promise<void>;
  /** Stop the timer and listeners (tests, hot reload). */
  dispose: () => void;
  /** Events waiting, for tests. */
  pending: () => number;
}

/** Keep primitives, clip long strings, drop everything else. Never throws. */
export function sanitizeProps(props: Record<string, unknown> | undefined): MetricProps {
  const out: MetricProps = {};
  if (props === undefined || props === null || typeof props !== 'object') return out;
  let count = 0;
  for (const [key, value] of Object.entries(props)) {
    if (count >= MAX_PROPS) break;
    if (typeof value === 'string') out[key] = value.slice(0, MAX_STRING);
    else if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue;
      out[key] = value;
    } else if (typeof value === 'boolean' || value === null) out[key] = value;
    else continue;
    count += 1;
  }
  return out;
}

export function createTelemetry(deps: TelemetryDeps): Telemetry {
  let buffer: MetricEvent[] = [];
  let inFlight: Promise<void> | null = null;
  const setTimer = deps.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearTimer =
    deps.clearInterval ??
    ((handle) => globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>));

  async function flush(): Promise<void> {
    if (inFlight !== null) await inFlight;
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    let uid: string | null = null;
    try {
      uid = await deps.currentUid();
    } catch {
      uid = null;
    }
    if (uid === null) return; // signed out: the rules would refuse; drop.
    inFlight = (async () => {
      try {
        await deps.write(batch, uid);
      } catch {
        // Swallowed on purpose: see the module note.
      }
    })();
    try {
      await inFlight;
    } finally {
      inFlight = null;
    }
  }

  function fireAndForget(): void {
    void flush().catch(() => undefined);
  }

  const timer = setTimer(fireAndForget, FLUSH_INTERVAL_MS);
  const onVisibility = () => {
    if (deps.document?.visibilityState === 'hidden') fireAndForget();
  };
  deps.document?.addEventListener('visibilitychange', onVisibility);
  deps.window?.addEventListener('pagehide', fireAndForget);

  return {
    track(name, props) {
      try {
        buffer.push({ name, props: sanitizeProps(props) });
        if (buffer.length > MAX_BUFFER) buffer = buffer.slice(buffer.length - MAX_BUFFER);
        if (buffer.length >= FLUSH_AT) fireAndForget();
      } catch {
        // Never let telemetry throw into a click handler.
      }
    },
    flush,
    dispose() {
      clearTimer(timer);
      deps.document?.removeEventListener('visibilitychange', onVisibility);
      deps.window?.removeEventListener('pagehide', fireAndForget);
    },
    pending: () => buffer.length,
  };
}
