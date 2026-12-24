/**
 * Announce ONCE, before any test file runs, that this suite is about to verify
 * nothing — and hand the answer to the test files so they do not each re-probe
 * and re-announce.
 *
 * The per-file gate in `setup.ts` is what actually skips the tests, but each
 * test file is its own module registry (and may be its own process), so an
 * announcement made there is made once per file. A global setup runs once, in
 * vitest's main process, which is where a single line belongs. `provide` is the
 * only channel that reliably crosses into the workers.
 */

import type { TestProject } from 'vitest/node';
import {
  announceSkip,
  emulatorsAreRequired,
  probeEmulators,
  skipReason,
  type ProbeResult,
} from './probe';

declare module 'vitest' {
  interface ProvidedContext {
    tmsEmulatorProbe: ProbeResult;
  }
}

export default async function setup(project: TestProject): Promise<void> {
  const result = await probeEmulators();
  if (!result.available) {
    // In CI a skip is a green tick over a suite that verified nothing, so it throws instead — here,
    // before any file runs, which is where one message belongs. See `emulatorsAreRequired`.
    if (emulatorsAreRequired()) throw new Error(skipReason(result.reason));
    announceSkip(result.reason);
  }
  project.provide('tmsEmulatorProbe', result);
}
