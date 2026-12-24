/**
 * The test process's own view of the emulator suite: Admin reads, the bundle as an app fetches it,
 * and the machine-translation drain.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  CAN_TRANSLATE,
  type BundleManifest,
  type LocaleBundle,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResult,
} from '@locapush/shared';
import { fetchBundle } from './bundle';
import { drainProjectNow, type DrainNowResult } from '../../functions/src/mt/worker';

export const PROJECT = process.env.GCLOUD_PROJECT ?? 'demo-locapush';
/** `functions/.env.demo-locapush`: where the publisher writes when the project is `demo-locapush`. */
export const BUNDLES_BUCKET = `${PROJECT}-bundles`;

export function adminDb(): Firestore {
  const app =
    getApps().find((a) => a.name === 'tms-e2e') ?? initializeApp({ projectId: PROJECT }, 'tms-e2e');
  return getFirestore(app);
}

/**
 * What the fake engine writes for a cell: the locale code in front of the source, verbatim.
 *
 * Verbatim is the point: `{name}` survives only if the worker's write-back keeps what the engine
 * returned. A test asserting the exact string is asserting the whole path, not the engine.
 */
export function fakeTranslation(sourceText: string, targetLocale: string): string {
  return `${targetLocale.toUpperCase()}: ${sourceText}`;
}

/**
 * A one-call engine standing where Claude stands, the same seam
 * `functions/test/__integration__/mt-worker.test.ts` uses ("a provider that answers in one call").
 * It never opens a socket.
 */
export const fakeEngine: TranslationProvider & { asked: TranslationRequest[] } = {
  name: 'claude',
  asked: [],
  capabilities: () => Promise.resolve(CAN_TRANSLATE),
  translate(requests) {
    this.asked.push(...requests);
    return Promise.resolve(
      requests.map((request): TranslationResult => ({
        keyName: request.keyName,
        targetLocale: request.targetLocale,
        text: fakeTranslation(request.sourceText, request.targetLocale),
      })),
    );
  },
};

/**
 * Drain what the panel queued, with the fake engine.
 *
 * WHY THE TEST DRAINS AND NOT THE EMULATOR. The `enqueueMachineTranslation` callable runs for real
 * in the Functions emulator and writes the queue; it then tries to drain with the REAL engines,
 * which have no credential in any emulator and report themselves unavailable, so the cells stay
 * `pending`. This runs the shipped `drainProjectNow` — the very function the callable calls — with
 * the fake engine in place of the real one, so only the network call is substituted.
 */
export async function drainWithFakeEngine(projectId: string): Promise<DrainNowResult> {
  return drainProjectNow(
    { db: adminDb(), provider: () => fakeEngine, now: () => new Date() },
    projectId,
    { deadline: new Date(Date.now() + 60_000), marginMs: 1_000 },
  );
}

/** The bundle root an app is configured with, pointed at the Storage emulator. */
export function bundleBaseUrl(): string {
  return `http://${process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? '127.0.0.1:9199'}/${BUNDLES_BUCKET}`;
}

/** The live bundle, as an app configured with the Storage emulator's root fetches it. */
export async function fetchLiveBundle(
  projectId: string,
): Promise<{ manifest: BundleManifest; locales: Record<string, LocaleBundle> }> {
  return fetchBundle(bundleBaseUrl(), projectId);
}
