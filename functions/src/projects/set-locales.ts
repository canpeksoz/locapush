/**
 * Change a project's target locales AFTER it has keys — the pass a browser cannot do.
 *
 * WHY IT IS A FUNCTION AND NOT A FIELD WRITE. Every key carries its own `translations` and `status`
 * maps, frozen at creation from the project's locale list (`createKeyState`). So a locale added to
 * the project document ALONE is invisible in both directions: `coverageByLocale` counts a key with
 * no entry for it as not present and reports 100%, and `localesNeedingMachineTranslation` iterates
 * the key's own map, so nothing is ever queued for it. The project would claim a locale, report it
 * complete, and ship `{"locale":"fr","dir":"ltr","strings":{}}` forever. The panel's editor refuses
 * above `keyCount: 0` for exactly that reason and says so on screen.
 *
 * WHY IT IS BEING WRITTEN NOW. It stopped being a backlog item on 2026-09-15 and became a blocker:
 * the locale registry now recognises `es-MX`, `pt-PT` and `fr-CA`, and the one project that wants
 * them carries 428 keys, so its locale list is locked. This Function is the whole distance between
 * that decision and those three locales.
 *
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 * THE ORDER OF THE THREE PHASES IS THE DESIGN, exactly as it is in `publish.ts`, and for the same
 * reason: a run that dies halfway must leave a state that is harmless and that re-running repairs.
 *
 *     1. ADD to every key        keys gain the new locales; the project still lists the old set
 *     2. WRITE the project       the new list becomes the truth, additions now complete
 *     3. REMOVE from every key   the dropped locales leave the keys
 *
 * The invariant that buys: AT NO POINT DOES THE PROJECT LIST A LOCALE THE KEYS DO NOT CARRY. Every
 * intermediate state is the opposite one — keys carrying an entry the project does not list — and
 * that one is inert: `coverageByLocale` and the publisher both iterate the PROJECT's list, the
 * enqueue callable skips a cell naming a locale the project does not target, and the next run of
 * this Function tidies it. The reverse state is the corruption this whole Function exists to
 * prevent, so it must not exist even for a second.
 *
 * Doing it in one transaction is not an option and not a shortcut avoided: a transaction may touch
 * 500 documents, and the requirement is 5,000 keys.
 *
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 * WHAT IT DOES NOT TOUCH, each for a stated reason:
 *
 *   - `KeyDoc.updatedAt` — a backfill is a structural change, not an edit by a person. Moving it on
 *     428 keys would say every key was edited at the moment somebody added a locale.
 *   - `sourceLocale` — changing it has to mark every key outdated in every target and enqueue a
 *     re-run (conflict report C8). A different pass, and it is still not written.
 *   - the machine-translation queue — adding a locale opens empty cells and does not fill them.
 *     Whoever wants them translated presses translate, which is the design's rule that an edit must
 *     never silently spend money.
 *
 * WHAT IT DOES SET IS `dirty`, and only where removing a locale changed what ships. An ADDED locale
 * is an empty cell, which `shipsString` excludes, so the bundle is byte-identical and the key is not
 * dirty. A REMOVED locale that carried a shipping string changes the bundle, so that key is dirty
 * and the project's `draftDirty` follows — otherwise the panel would report nothing to publish while
 * the live bundle still served a locale the project has dropped.
 */

import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  addLocales,
  isRtlLocale,
  removeLocales,
  shipsString,
  type KeyDoc,
  type KeyState,
  type ProjectDoc,
} from '@locapush/shared';
import { PublishError } from '../publish/errors';

/** Firestore's documented per-batch limit, the same constant `publish.ts` writes against. */
const MAX_BATCH_WRITES = 500;

export interface SetProjectLocalesInput {
  projectId: string;
  /** The complete target list the project should end with. The source locale is not one of them. */
  locales: readonly string[];
}

export interface SetProjectLocalesResult {
  /** The list as it now stands, in the order given. */
  locales: string[];
  added: string[];
  removed: string[];
  /** Key documents written by the add phase and the remove phase, counted once each. */
  keysTouched: number;
  /** Keys whose `dirty` flag this run RAISED, because a removal changed what they ship. */
  keysMarkedDirty: number;
}

export interface SetLocalesDeps {
  db: Firestore;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Set the list, and make every key agree with it.
 *
 * Returns what changed rather than nothing, so the panel can say "3 locales added across 428 keys"
 * instead of "done" — a pass over every document in a collection deserves a sentence with numbers
 * in it.
 */
export async function setProjectLocales(
  deps: SetLocalesDeps,
  input: SetProjectLocalesInput,
): Promise<SetProjectLocalesResult> {
  const projectRef = deps.db.collection('projects').doc(input.projectId);
  const snapshot = await projectRef.get();
  if (!snapshot.exists) {
    throw new PublishError('not-found', 'This project does not exist.');
  }
  const project = snapshot.data() as ProjectDoc;

  const wanted = [...input.locales];
  if (wanted.includes(project.sourceLocale)) {
    throw new PublishError(
      'invalid-argument',
      `The source locale (${project.sourceLocale}) is not a target locale. Changing the source is a separate operation.`,
    );
  }

  const current = project.locales;
  const added = wanted.filter((locale) => !current.includes(locale));
  const removed = current.filter((locale) => !wanted.includes(locale));

  const keysRef = projectRef.collection('keys');
  const keys = await keysRef.get();
  const touched = new Set<string>();
  let keysMarkedDirty = 0;

  /* PHASE 1 — every key gains the added locales, before the project claims them. */
  if (added.length > 0) {
    const writes = keys.docs
      .map((doc) => {
        const state = doc.data() as KeyDoc;
        const next = addLocales(state, { locales: added });
        // Only the keys that actually changed: a key created after a previous run of this Function
        // already carries the entry, and rewriting it would cost a write for nothing.
        const changed = added.some((locale) => !(locale in state.status));
        return changed ? { id: doc.id, next } : undefined;
      })
      .filter((write): write is { id: string; next: KeyState } => write !== undefined);

    for (const batchWrites of chunk(writes, MAX_BATCH_WRITES)) {
      const batch = deps.db.batch();
      for (const write of batchWrites) {
        batch.update(keysRef.doc(write.id), {
          translations: write.next.translations,
          status: write.next.status,
        });
        touched.add(write.id);
      }
      await batch.commit();
    }
  }

  /* PHASE 2 — the list becomes the truth. One write, after the additions and before the removals. */
  await projectRef.update({
    locales: wanted,
    rtlLocales: wanted.filter((locale) => isRtlLocale(locale)),
    updatedAt: FieldValue.serverTimestamp(),
  });

  /* PHASE 3 — the dropped locales leave the keys, and `dirty` follows what stopped shipping. */
  if (removed.length > 0) {
    const writes = keys.docs
      .map((doc) => {
        const state = doc.data() as KeyDoc;
        const present = removed.some((locale) => locale in state.status);
        if (!present) return undefined;
        const next = removeLocales(state, { locales: removed });
        // `shipsString` is the publisher's own rule, imported rather than restated: a removed locale
        // only changes the bundle if it was actually shipping a string.
        const wasShipping = removed.some((locale) =>
          shipsString(state, locale, project.sourceLocale),
        );
        return { id: doc.id, next, wasShipping };
      })
      .filter(
        (write): write is { id: string; next: KeyState; wasShipping: boolean } =>
          write !== undefined,
      );

    for (const batchWrites of chunk(writes, MAX_BATCH_WRITES)) {
      const batch = deps.db.batch();
      for (const write of batchWrites) {
        batch.update(keysRef.doc(write.id), {
          translations: write.next.translations,
          status: write.next.status,
          ...(write.wasShipping ? { dirty: true } : {}),
        });
        touched.add(write.id);
        if (write.wasShipping) keysMarkedDirty += 1;
      }
      await batch.commit();
    }
  }

  if (keysMarkedDirty > 0) {
    await projectRef.update({ draftDirty: true, updatedAt: FieldValue.serverTimestamp() });
  }

  return { locales: wanted, added, removed, keysTouched: touched.size, keysMarkedDirty };
}
