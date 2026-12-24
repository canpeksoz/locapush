import { describe, expect, it } from 'vitest';
import * as functions from '../src/index';

/**
 * Every deployed function lands in `europe-west1` — asserted on the ENDPOINT the
 * framework computed, not on the source that was meant to produce it.
 *
 * THIS TEST EXISTS BECAUSE THE OBVIOUS WAY IS WRONG AND SILENT. The v2 builders
 * read `getGlobalOptions()` eagerly, at the moment `onCall`/`onSchedule`/
 * `onRequest` is called, and an ES module is fully evaluated before the body of
 * the module importing it. So `src/index.ts`'s `setGlobalOptions({ region })`
 * runs AFTER every function declared in an imported module has already been
 * built, and those functions inherit nothing. Measured 2026-09-10 on the built
 * bundle: `enqueueMachineTranslation` and `mtWorker` both reported
 * `region: undefined` — i.e. `us-central1`, away from both the Firestore
 * database and the bundle bucket — while `healthCheck`, declared inside
 * `index.ts` after the call, reported `["europe-west1"]`.
 *
 * Nothing else would have caught it: it is not a type error, no unit test
 * touches deployment metadata, and the emulator serves a function whatever
 * region it claims. It shows up on the bill and in the latency, months later.
 */
describe('deployment region', () => {
  /**
   * Anything the framework built. `__endpoint` is deployment metadata the v2 builders attach to
   * the returned function; it is not on any of their public types, so it is read through a
   * narrowed shape rather than asserted onto their union — the point of this test is what the
   * framework actually produced, and a cast that assumed the field would defeat it.
   */
  interface BuiltFunction {
    __endpoint: { region?: string[] };
  }

  function builtEndpoint(value: unknown): BuiltFunction | undefined {
    if (typeof value !== 'function') return undefined;
    const candidate = value as Partial<BuiltFunction>;
    return typeof candidate.__endpoint === 'object' && candidate.__endpoint !== null
      ? (candidate as BuiltFunction)
      : undefined;
  }

  const endpoints = Object.entries(functions).flatMap(([name, value]) => {
    const built = builtEndpoint(value);
    return built === undefined ? [] : [[name, built] as const];
  });

  it('exports exactly the functions this codebase deploys', () => {
    // Liveness control: every assertion below iterates `endpoints`, so an empty
    // or shrunken list would make them all pass while measuring nothing.
    expect(endpoints.map(([name]) => name).sort()).toEqual([
      // Added 2026-09-14. This list going red on a new export is the point of writing it out:
      // a function nobody listed here would also be a function nobody checked the region of.
      // Added 2026-11-05: the M6 workspace team callables.
      'acceptInvites',
      'checkServing',
      // BYO key (option B), 2026-11-06.
      'clearEngineKey',
      'createInvite',
      'enqueueMachineTranslation',
      // M4 bulk translate, 2026-11-05.
      'estimateTranslation',
      'getEngineKeyStatus',
      'healthCheck',
      // The MCP connector, 2026-12-23 (docs/mcp-design.md).
      'mcp',
      'mtWorker',
      'publishRelease',
      // Item 5a, 2026-11-05: import history.
      'recordImport',
      // Company domains (ruling), 2026-11-09.
      'registerCompany',
      'removeCompany',
      'removeMember',
      'revokeInvite',
      'rollbackRelease',
      'runBulkTranslation',
      'setEngineKey',
      'setMemberRole',
      'setProjectLocales',
      'stopTranslationRun',
      'undoTranslationRun',
    ]);
  });

  // Named per endpoint so a failure says WHICH function would deploy to the
  // wrong continent, rather than just that one of them would.
  it.each(endpoints)('%s deploys to europe-west1', (_name, fn) => {
    expect(fn.__endpoint.region).toEqual(['europe-west1']);
  });
});
