/**
 * The integrations waitlist (redesign brief section 6: `waitlist/{id}  email, platform, at`).
 *
 * CREATE-ONLY. `firestore.rules` admits a signed-in create with exactly these three fields, an
 * email of at most 320 characters, a platform of at most 40, and `at` equal to the request time —
 * which is why `at` is a `serverTimestamp()` and never a client clock. Nobody reads the collection
 * back from the panel, so there is no query here and no "already on the list" check.
 */

import { addDoc, collection, serverTimestamp, type Firestore } from 'firebase/firestore';

export interface WaitlistEntry {
  email: string;
  /** A platform id from the integrations page, e.g. `react_native`. */
  platform: string;
}

export const WAITLIST_COLLECTION = 'waitlist';

export async function joinWaitlist(db: Firestore, entry: WaitlistEntry): Promise<void> {
  await addDoc(collection(db, WAITLIST_COLLECTION), {
    email: entry.email,
    platform: entry.platform,
    at: serverTimestamp(),
  });
}
