/**
 * Is there really a pair of emulators there? — and saying so out loud when not.
 *
 * Kept out of `setup.ts` because `global-setup.ts` imports it, and a global
 * setup file runs in vitest's main process where importing the test API is not
 * allowed.
 *
 * WHY A PROBE AT ALL. The root `pnpm test` has to include this suite when the
 * emulators are up and skip it cleanly when they are not. A suite that quietly
 * does nothing is worse than no suite, so the skip is announced and the reason
 * always names the host and port that was tried.
 */

import { AUTH_EMULATOR, FIRESTORE_EMULATOR } from './firebase-emulator';

export interface ProbeResult {
  available: boolean;
  /** Printed verbatim when the suite skips, so a skip can never be silent. */
  reason: string;
}

/**
 * The probe is an HTTP GET at the emulator's root, and it checks the BODY, not
 * just that something answered. That is what lets two failure modes be told
 * apart:
 *
 *   - nothing listening    -> the connection is refused
 *   - something else there -> a response arrives that is not the emulator's
 *
 * The Firestore emulator answers `Ok`; the Auth emulator answers JSON
 * containing `authEmulator`. One ambiguity CANNOT be resolved from outside and
 * is therefore stated in the message rather than guessed at: a port with nothing
 * on it looks the same whether the emulator is down or running on another port.
 */
async function probeOne(
  label: string,
  host: string,
  port: number,
  expected: (body: string) => boolean,
): Promise<ProbeResult> {
  const url = `http://${host}:${String(port)}/`;
  let body: string;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    body = await response.text();
  } catch (error) {
    return {
      available: false,
      reason: `no ${label} emulator answered at ${url} (${String(error)}) — it is not running, or it is running on a different port`,
    };
  }
  if (!expected(body)) {
    return {
      available: false,
      reason: `something answered at ${url} but it is NOT the ${label} emulator (body began ${JSON.stringify(body.slice(0, 60))}) — wrong port`,
    };
  }
  return { available: true, reason: '' };
}

let probe: Promise<ProbeResult> | undefined;

export function probeEmulators(): Promise<ProbeResult> {
  probe ??= (async () => {
    const firestore = await probeOne(
      'Firestore',
      FIRESTORE_EMULATOR.host,
      FIRESTORE_EMULATOR.port,
      (body) => body.trim() === 'Ok',
    );
    if (!firestore.available) return firestore;
    return probeOne('Auth', AUTH_EMULATOR.host, AUTH_EMULATOR.port, (body) =>
      body.includes('authEmulator'),
    );
  })();
  return probe;
}

/**
 * The one reason to skip that is not about the emulators at all.
 *
 * `vitest.config.ts` (the panel's UNIT project) includes `src/***.test.ts`,
 * which also matches these files. They cannot run there — jsdom, no emulator,
 * and `firebase/firestore` mocked in the sibling files — so they bow out with a
 * reason instead of reddening the unit gate. The marker is set by
 * `vitest.integration.config.ts`. The real fix is an `exclude` in the unit
 * config, which this task does not own: reported as a FINDING.
 *
 * Returns `undefined` when the marker is present, i.e. when the emulators are
 * the only open question.
 */
export function wrongProjectReason(): ProbeResult | undefined {
  if (process.env.TMS_PANEL_INTEGRATION === '1') return undefined;
  return {
    available: false,
    reason:
      'this file was collected by the panel UNIT project (vitest.config.ts includes src/**/*.test.ts); it only runs under vitest.integration.config.ts',
  };
}

const ANNOUNCED = '__tmsPanelIntegrationSkipAnnounced';
type AnnounceAwareGlobal = typeof globalThis & { [ANNOUNCED]?: true };

/**
 * One line, on stderr, that a human scanning CI output cannot miss.
 *
 * `process.stderr.write` rather than `console.error`: vitest intercepts console
 * output, and — measured — its default reporter prints nothing a hook logged
 * when every test in that file then skips. This line's entire job is to be
 * impossible to swallow.
 */
/**
 * Whether a skip is allowed at all.
 *
 * A LOUD SKIP IS THE RIGHT ANSWER ON A LAPTOP and the wrong one in CI. Locally the emulators may
 * legitimately be down, and a suite that refused to run would stop somebody testing something else.
 * In CI there is no such case: the emulators are part of the job, so "not there" is a broken job,
 * and a skip would be a green tick over a suite that verified nothing — which is the exact failure
 * this repo found on 2026-09-15, when 161 Dart tests turned out to have never been run by anything.
 *
 * So CI sets `TMS_REQUIRE_EMULATORS=1` and the skip becomes a hard failure carrying the same reason.
 */
export function emulatorsAreRequired(): boolean {
  return process.env.TMS_REQUIRE_EMULATORS === '1';
}

/** The sentence a skip prints, and the one a required run throws. Shared so they cannot drift. */
export function skipReason(reason: string): string {
  return `PANEL INTEGRATION SUITE SKIPPED, NOTHING WAS VERIFIED: ${reason} — start them with \`pnpm emulators\`, or run \`pnpm --filter @locapush/panel test:integration\` inside \`firebase emulators:exec\`.`;
}

export function announceSkip(reason: string): void {
  const scope = globalThis as AnnounceAwareGlobal;
  if (scope[ANNOUNCED] === true) return;
  scope[ANNOUNCED] = true;
  process.stderr.write(`\n!!! ${skipReason(reason)}\n\n`);
}

/**
 * The quieter sibling, for the case where these files were merely collected by
 * the wrong project.
 *
 * It is not the alarming banner: nothing is being missed there, because the
 * integration project runs separately and announces for itself. One line per
 * worker process, so `pnpm test` says why 12 tests are skipped without four
 * screens of shouting.
 */
export function announceWrongProject(reason: string): void {
  const scope = globalThis as AnnounceAwareGlobal;
  if (scope[ANNOUNCED] === true) return;
  scope[ANNOUNCED] = true;
  process.stderr.write(`note: ${reason}\n`);
}
