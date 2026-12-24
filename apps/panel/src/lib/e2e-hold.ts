/**
 * An e2e-only hold on the workspace-role read, so a spec can press a key while the role is still
 * loading and know it is (ruling 2026-11-09 #1: focus mode's ⌘↵ does nothing until then).
 *
 * WHY A HOOK. The role is one `getDoc` multiplexed onto the same Firestore watch stream as the
 * project and the keys, so the network cannot delay it alone, and the emulator has no latency
 * knob. Racing a fast read is what made the M7 gate's ⌘↵ test flaky in the first place.
 *
 * HOW. A spec's init script puts a promise on `window.__tmsE2eHoldRole` before the panel loads;
 * `useMyRole`'s query awaits it before reading, and the spec resolves it when it wants the role to
 * arrive. Without the global nothing waits.
 *
 * NEVER IN PRODUCTION. The only call sits behind `import.meta.env.VITE_USE_EMULATORS === '1'`, a
 * build-time constant that is false in `vite build`, so the call and this module are dropped; the
 * global's name is an emulator marker in `scripts/assert-production-build.mjs`, which fails a
 * production build that still carries it.
 */

const HOLD_ROLE = '__tmsE2eHoldRole';

type HoldGlobal = typeof globalThis & { [HOLD_ROLE]?: unknown };

/** Resolves when the spec releases the role read; at once when no spec holds it. */
export async function e2eRoleHold(): Promise<void> {
  const hold = (globalThis as HoldGlobal)[HOLD_ROLE];
  if (hold instanceof Promise) await hold;
}
