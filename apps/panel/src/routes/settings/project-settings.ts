/**
 * The project-document fields the Settings screen may write from the browser, and the conditions
 * under which it may write them.
 *
 * WHY THIS IS A SHORT LIST. `firestore.rules` says `allow update: if isMember(projectId)` on the
 * project document, so a member can write ANY field on it — which is exactly why the screen has to
 * be careful rather than permitted. Permission is not the constraint here; completeness is.
 *
 * `autoRetranslateOutdated` is a flag that changes what the NEXT edit does and touches nothing that
 * already exists: no key document, no queue entry, no published bundle. Flipping it is complete
 * after one write.
 *
 * `locales` IS COMPLETE AFTER ONE WRITE TOO — BUT ONLY WHILE THE PROJECT HAS NO KEYS, and that is
 * the whole of {@link setProjectLocales} below. Every key carries its own `translations` and
 * `status` maps, frozen at creation from the project's locale list (`createKeyState`), so on a
 * project that HAS keys a locale added to the list alone is a locale that would never be machine
 * translated — `localesNeedingMachineTranslation` iterates a key's OWN status map — and that would
 * report 100% coverage while shipping an empty bundle: `coverageByLocale` counts a key with no
 * entry for the locale as not present at all, and `percent` returns 100 for a zero total. Opening
 * that hole on every key is an all-or-nothing pass over the whole `keys` collection, which is a
 * Cloud Function's job (`addLocales` in `@locapush/shared` is the per-key half, already written and
 * still uncalled). With zero keys there are no holes to open, so the list write is the entire
 * operation rather than the first half of one.
 *
 * `sourceLocale` is not like either of them at any key count: changing it has to mark every key
 * outdated in every target AND enqueue a re-run in one pass (conflict report C8). The screen
 * renders it disabled and says so.
 *
 * THE PANEL IS TOLD ABOUT THIS FLAG FROM SOMEWHERE ELSE. The Import screen's
 * consequence note ends "Automatic re-translation is off — turn it on in
 * Settings", with `Settings` a link to this tab (conflict report C5, as the
 * product owner corrected it). A Settings screen with no such switch would make
 * that link a dead end.
 */

import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import {
  doc,
  runTransaction,
  serverTimestamp,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { isRtlLocale } from '@locapush/shared';

export interface AutoRetranslateInput {
  projectId: string;
  enabled: boolean;
}

/**
 * Flip `autoRetranslateOutdated`.
 *
 * `updateDoc`, not `setDoc` with a merge: this must fail on a project document
 * that does not exist rather than create a project consisting of one boolean.
 * `updatedAt` moves with it because every other write in the panel moves it, and
 * a settings change that left the timestamp alone would make the project look
 * untouched.
 */
export async function writeAutoRetranslate(
  db: Firestore,
  input: AutoRetranslateInput,
): Promise<void> {
  await updateDoc(doc(db, 'projects', input.projectId), {
    autoRetranslateOutdated: input.enabled,
    updatedAt: serverTimestamp(),
  });
}

/**
 * The switch's mutation.
 *
 * The project document is loaded once by `ProjectShell` under `['project', id]`
 * and handed to every screen through context, so nothing here re-reads it —
 * invalidating that key is what makes the switch show its new position, and it
 * is also what makes the Import screen's consequence note change on the next
 * visit. Without the invalidation the write would land and the whole app would
 * keep rendering the old value until a reload.
 */
export function useAutoRetranslateToggle(
  db: Firestore,
  context: { projectId: string },
): UseMutationResult<void, Error, boolean> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (enabled: boolean) =>
      writeAutoRetranslate(db, { projectId: context.projectId, enabled }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['project', context.projectId] });
    },
  });
}

/**
 * Thrown when the project gained a key before the write landed.
 *
 * It carries the count so the message can say what happened rather than that something did.
 */
export class ProjectHasKeysError extends Error {
  readonly keyCount: number;

  constructor(keyCount: number) {
    super(
      `This project now has ${String(keyCount)} ${keyCount === 1 ? 'key' : 'keys'}, so its target ` +
        'locales can no longer be changed from the browser: each key would need the new locale ' +
        'opened as an empty hole in its own translations and status maps.',
    );
    this.name = 'ProjectHasKeysError';
    this.keyCount = keyCount;
  }
}

export interface SetProjectLocalesInput {
  projectId: string;
  /** The complete target list, not a delta: what the project will hold afterwards. */
  locales: readonly string[];
}

/**
 * Replace a project's target locales, and refuse if it has any keys.
 *
 * THE GUARD IS INSIDE THE TRANSACTION, NOT BEFORE IT. The screen already knows `keyCount` — it is
 * on the project document it renders — and checking it there would be a check against a number read
 * when the page loaded. An import committing between the render and the press is exactly the case
 * worth surviving, and only a read inside the transaction sees it: Firestore aborts the write if
 * the document changed under it. So the race loses instead of corrupting the project.
 *
 * IT FAILS CLOSED ON AN UNREADABLE COUNT. A project document with no numeric `keyCount` is not
 * treated as empty — `NaN !== 0` refuses, and the message says the count could not be read. The
 * alternative is a default that quietly permits the one write this function exists to gate.
 *
 * `rtlLocales` is DERIVED here exactly as `createProject` derives it, from `isRtlLocale` and not
 * from anything the caller passes: direction follows the language, so a second opinion could only
 * ever disagree with the first.
 */
export async function setProjectLocales(
  db: Firestore,
  input: SetProjectLocalesInput,
): Promise<void> {
  const projectRef = doc(db, 'projects', input.projectId);

  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(projectRef);
    if (!snapshot.exists()) {
      throw new Error(`Project ${input.projectId} does not exist.`);
    }

    const raw: unknown = snapshot.get('keyCount');
    const keyCount = typeof raw === 'number' ? raw : Number.NaN;
    if (keyCount !== 0) {
      throw new ProjectHasKeysError(keyCount);
    }

    const locales = [...input.locales];
    transaction.update(projectRef, {
      locales,
      rtlLocales: locales.filter((locale) => isRtlLocale(locale)),
      updatedAt: serverTimestamp(),
    });
  });
}

/**
 * The target-locale editor's mutation.
 *
 * It invalidates the same `['project', id]` key the switch does, because `ProjectShell` loads the
 * project once and hands it to every screen through context: without the invalidation the write
 * lands and the whole app keeps rendering the old locale list until a reload — including the chip
 * row directly above the field that just added one.
 */
export function useSetProjectLocales(
  db: Firestore,
  context: { projectId: string },
): UseMutationResult<void, Error, readonly string[]> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (locales: readonly string[]) =>
      setProjectLocales(db, { projectId: context.projectId, locales }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['project', context.projectId] });
    },
  });
}
