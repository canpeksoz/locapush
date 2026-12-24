/**
 * The telemetry API other lanes call. See `telemetry.ts` for where events go and why.
 *
 * CALL SITES THE COORDINATOR WIRES (each is one line, fire and forget, never awaited):
 *   - publish success (Releases / topbar Publish, after `publishRelease` resolves):
 *       trackPublishSucceeded({ projectId, version, previousVersion, projectCreatedAt })
 *   - onboarding (wizard, each time a step is completed; `done` on the last one):
 *       trackOnboardingStep({ projectId, step, done })
 *   - key reviewed (Keys bulk "Mark reviewed", focus-mode review, cell review):
 *       trackKeysReviewed({ projectId, count, locale })
 *     WIRED (M7 fixes #2) in the v2 data layer, so every v2 Mark reviewed reaches it: the bulk bar,
 *     the key sheet, the phone's Looks good and bulk bar, focus mode (`useBulkKeyActionV2`,
 *     `useKeyMarkReviewedV2` in `v2/data/keys.ts`) and the result bar's Mark all reviewed
 *     (`useMarkCellsReviewed` in `v2/data/translation-runs.ts`). `count` is the CELLS reviewed, and
 *     focus mode's ⌘↵ on an edited cell counts as a review (`trackReviewedByEdit`); a plain saved
 *     edit is not counted (ruling 2026-11-09 #2).
 *   - review coverage (Overview, once its counts have loaded):
 *       trackReviewCoverage({ projectId, reviewedCells, totalCells })
 *     WIRED (M7 fixes #2) in `OverviewPage`, once per project per mount.
 *   - editor active (after any successful write of a key or translation):
 *       trackEditorActive({ projectId })
 */

import { createTelemetry, type MetricEvent, type MetricName, type Telemetry } from './telemetry';

export {
  createTelemetry,
  sanitizeProps,
  FLUSH_AT,
  FLUSH_INTERVAL_MS,
  MAX_BUFFER,
  type MetricEvent,
  type MetricName,
  type MetricProps,
  type Telemetry,
  type TelemetryDeps,
} from './telemetry';

/**
 * Write one batch to `metrics`. Firebase is imported lazily so that importing this module (which
 * every page lane will) neither initialises Firebase nor starts anything in a test.
 */
async function writeToFirestore(events: readonly MetricEvent[], uid: string): Promise<void> {
  const [{ db }, { collection, doc, serverTimestamp, writeBatch }] = await Promise.all([
    import('@/lib/firebase'),
    import('firebase/firestore'),
  ]);
  const batch = writeBatch(db);
  const metrics = collection(db, 'metrics');
  for (const event of events) {
    batch.set(doc(metrics), {
      name: event.name,
      props: { ...event.props, uid },
      at: serverTimestamp(),
    });
  }
  await batch.commit();
}

async function currentUid(): Promise<string | null> {
  const { auth } = await import('@/lib/firebase');
  return auth.currentUser?.uid ?? null;
}

let instance: Telemetry | null = null;

function telemetry(): Telemetry {
  if (instance === null) {
    instance = createTelemetry({
      write: writeToFirestore,
      currentUid,
      ...(typeof document === 'undefined' ? {} : { document }),
      ...(typeof window === 'undefined' ? {} : { window }),
    });
  }
  return instance;
}

/** Replace the shared instance (tests only). Pass `null` to reset to the default on next use. */
export function setTelemetryForTests(next: Telemetry | null): void {
  instance?.dispose();
  instance = next;
}

/** Record one event. Synchronous, never throws, never blocks. */
export function track(name: MetricName, props?: Record<string, unknown>): void {
  try {
    telemetry().track(name, props);
  } catch {
    // Never.
  }
}

// ---------------------------------------------------------------------------------------------
// Typed helpers, one per question the four metrics ask.

/** Time to first publish: `firstPublish` is true when the project had never published before. */
export function trackPublishSucceeded(input: {
  projectId: string;
  version: number;
  /** The published version before this release; 0 when it never published. */
  previousVersion: number;
  projectCreatedAt?: Date | null;
  now?: Date;
}): void {
  const now = input.now ?? new Date();
  const createdAt = input.projectCreatedAt ?? null;
  track('publish_succeeded', {
    projectId: input.projectId,
    version: input.version,
    firstPublish: input.previousVersion <= 0,
    msSinceProjectCreated: createdAt === null ? null : now.getTime() - createdAt.getTime(),
  });
}

/** Onboarding completion: one event per completed step, plus `onboarding_completed` at the end. */
export function trackOnboardingStep(input: {
  projectId: string;
  step: number;
  done: boolean;
}): void {
  track('onboarding_step', { projectId: input.projectId, step: input.step, done: input.done });
  if (input.done) track('onboarding_completed', { projectId: input.projectId, step: input.step });
}

/** % reviewed per project, from actions: how many cells one review action marked reviewed. */
export function trackKeysReviewed(input: {
  projectId: string;
  count: number;
  locale?: string;
}): void {
  if (!(input.count > 0)) return;
  track('keys_reviewed', {
    projectId: input.projectId,
    count: input.count,
    locale: input.locale ?? null,
  });
}

/** % reviewed per project, as a snapshot: send when a page has the project's counts loaded. */
export function trackReviewCoverage(input: {
  projectId: string;
  reviewedCells: number;
  totalCells: number;
}): void {
  const { reviewedCells, totalCells } = input;
  if (!(totalCells > 0)) return;
  track('review_coverage', {
    projectId: input.projectId,
    reviewedCells,
    totalCells,
    percentReviewed: Math.round((reviewedCells / totalCells) * 1000) / 10,
  });
}

const activeDays = new Set<string>();

/**
 * Weekly active editors: one `editor_active` per UTC day per tab. Call after any successful edit;
 * repeated calls the same day are free. The uid is added by the writer.
 */
export function trackEditorActive(input: { projectId?: string; now?: Date } = {}): void {
  const day = (input.now ?? new Date()).toISOString().slice(0, 10);
  if (activeDays.has(day)) return;
  activeDays.add(day);
  track('editor_active', { projectId: input.projectId ?? null, day });
}

/** Tests only: forget which days already reported activity. */
export function resetEditorActiveForTests(): void {
  activeDays.clear();
}
