/**
 * The one region every function in this codebase deploys to.
 *
 * `europe-west1` sits next to the Firestore database and the bundle bucket; a
 * function in another region pays a cross-region round trip on every read.
 *
 * WHY THIS CONSTANT EXISTS RATHER THAN `setGlobalOptions` ALONE. The v2 builders
 * read `getGlobalOptions()` EAGERLY, at the moment `onCall`/`onSchedule` is
 * called, and an ES module is fully evaluated before the body of the module that
 * imports it -- so any function declared in an imported module is built BEFORE
 * `src/index.ts` calls `setGlobalOptions`, and silently inherits nothing.
 * Measured 2026-09-10: `__endpoint.region` was `undefined` for both machine
 * translation functions and `["europe-west1"]` for `healthCheck`, which is
 * declared inside `index.ts` after the call. Every function outside `index.ts`
 * therefore states its region, from here, and `test/region.test.ts` asserts it
 * on every export so this cannot come back.
 */
export const FUNCTION_REGION = 'europe-west1';
