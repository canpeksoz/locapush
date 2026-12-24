/**
 * Which keys a rollback leaves unpublished.
 *
 * The subject is a comparison between what a key holds NOW and what the release
 * being restored actually SHIPPED, so every case is written as a pair: a bundle
 * (bytes that were live) and a key document (what Firestore holds today). The
 * question each one answers is the product owner's -- "is the app serving
 * something other than this key's current copy?" -- and never "did somebody
 * touch this document?".
 */

import { describe, expect, it } from 'vitest';
import {
  recomputeDirtyFlags,
  shippedStrings,
  type DirtyCandidateKey,
} from '../../src/publish/dirty';
import type { LocaleStrings } from '../../src/publish/diff';

/** The restored release, as the copied-forward locale files carry it. */
function shipped(entries: Record<string, Record<string, string>>): LocaleStrings {
  return new Map(Object.entries(entries));
}

/** One key document, defaulting to clean so a test that marks it says why. */
function key(overrides: Partial<DirtyCandidateKey> & { id: string }): DirtyCandidateKey {
  return {
    name: overrides.id,
    translations: {},
    status: {},
    dirty: false,
    ...overrides,
  };
}

/** The common case: an English source and one Turkish translation. */
function translated(id: string, en: string, tr: string): DirtyCandidateKey {
  return key({
    id,
    translations: { en, tr },
    status: { en: 'source', tr: 'reviewed' },
  });
}

const SOURCE = 'en';

describe('recomputeDirtyFlags', () => {
  it('marks NOTHING when the draft is identical to the release being restored', () => {
    // The whole point of comparing rather than re-marking everything: rolling
    // back a project nobody edited leaves the count at zero, so the panel does
    // not invent an unpublished change to explain a release it just made.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    expect(recomputeDirtyFlags(restored, [translated('a.b', 'Hi', 'Selam')], SOURCE)).toEqual([]);
  });

  it('marks a key whose translation has moved on since the restored release', () => {
    // v11 shipped `Selam`, the draft says `Merhaba`, and after the rollback the
    // app renders `Selam`. That is unpublished copy.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    expect(recomputeDirtyFlags(restored, [translated('a.b', 'Hi', 'Merhaba')], SOURCE)).toEqual([
      { id: 'a.b', dirty: true },
    ]);
  });

  it('marks a key the SOURCE string of which changed, not only a target', () => {
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    expect(recomputeDirtyFlags(restored, [translated('a.b', 'Hello', 'Selam')], SOURCE)).toEqual([
      { id: 'a.b', dirty: true },
    ]);
  });

  it('marks a key that did not exist at the restored release', () => {
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    const keys = [translated('a.b', 'Hi', 'Selam'), translated('a.c', 'New', 'Yeni')];
    expect(recomputeDirtyFlags(restored, keys, SOURCE)).toEqual([{ id: 'a.c', dirty: true }]);
  });

  it('does NOT mark a key that is empty on both sides', () => {
    // `bundle-build.ts` rule 1 omits an `empty` cell from a bundle, so "tr.json
    // has no string for a.b" and "a.b's tr cell is empty" are one shipped state.
    // Reading the absence as a difference would mark every untranslated key of
    // every project on the first rollback.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: {} });
    const untranslated = key({
      id: 'a.b',
      translations: { en: 'Hi', tr: '' },
      status: { en: 'source', tr: 'empty' },
    });
    expect(recomputeDirtyFlags(restored, [untranslated], SOURCE)).toEqual([]);
  });

  it('marks a cell that was empty at the restored release and now carries text', () => {
    // The app stops falling back to the source string, which is a change to
    // what it renders.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: {} });
    expect(recomputeDirtyFlags(restored, [translated('a.b', 'Hi', 'Selam')], SOURCE)).toEqual([
      { id: 'a.b', dirty: true },
    ]);
  });

  it('marks a cell that shipped text at the restored release and is empty now', () => {
    // The reverse, and it has to be symmetric: the app starts falling back.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    const emptied = key({
      id: 'a.b',
      translations: { en: 'Hi', tr: '' },
      status: { en: 'source', tr: 'empty' },
    });
    expect(recomputeDirtyFlags(restored, [emptied], SOURCE)).toEqual([{ id: 'a.b', dirty: true }]);
  });

  it('does not mark a key whose only shippable string is blank on both sides', () => {
    // A key that puts no bytes in any bundle either way. There is nothing about
    // it to publish, so it does not belong in a count of unpublished changes.
    const restored = shipped({ en: {}, tr: {} });
    const hollow = key({ id: 'a.b', translations: { en: '' }, status: { en: 'source' } });
    expect(recomputeDirtyFlags(restored, [hollow], SOURCE)).toEqual([]);
  });

  it('skips a key whose flag is already right, in either direction', () => {
    // The economy that survives the reversal: a write is emitted only when the
    // computed value DIFFERS from the stored one, so a 5,000-key project pays
    // for the flags that actually change and not for 5,000 restatements.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    const alreadyDirty = { ...translated('a.b', 'Hi', 'Merhaba'), dirty: true };
    expect(recomputeDirtyFlags(restored, [alreadyDirty], SOURCE)).toEqual([]);
    const alreadyClean = { ...translated('a.b', 'Hi', 'Selam'), dirty: false };
    expect(recomputeDirtyFlags(restored, [alreadyClean], SOURCE)).toEqual([]);
  });

  it('CLEARS a flag on a key that matches the restored release exactly', () => {
    // The reversal, and the reason for it. This used to return nothing here, on
    // the grounds that `tags`, `type` and `placeholders` still set `dirty` and
    // are invisible to a bundle comparison -- so a key whose translations agree
    // might still be legitimately unpublished. That premise came from a stale
    // line in `docs/backlog.md` and was FALSE against the code: measured
    // 2026-09-10, no metadata path dirties anything. So `dirty` means exactly
    // "content differs from the published bundle", this is a full
    // recomputation, and leaving a stale `true` would make the panel demand a
    // publish that would ship no new bytes.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    const flagged = { ...translated('a.b', 'Hi', 'Selam'), dirty: true };
    expect(recomputeDirtyFlags(restored, [flagged], SOURCE)).toEqual([{ id: 'a.b', dirty: false }]);
  });

  it('writes both directions in one pass, so a rollback needs no second sweep', () => {
    // The shape `chunkDirtyWrites` exists for: one list carrying per-id values.
    // A recomputation that could only express one value per run would need two
    // passes over 5,000 keys, and the second could fail on its own.
    const restored = shipped({
      en: { moved: 'Hi', matched: 'Bye' },
      tr: { moved: 'Selam', matched: 'Hoşça kal' },
    });
    const keys = [
      { ...translated('moved', 'Hi', 'Merhaba'), dirty: false },
      { ...translated('matched', 'Bye', 'Hoşça kal'), dirty: true },
    ];
    expect(recomputeDirtyFlags(restored, keys, SOURCE)).toEqual([
      { id: 'moved', dirty: true },
      { id: 'matched', dirty: false },
    ]);
  });

  it('clears the flag a MARK REVIEWED set, because the bundle bytes are identical', () => {
    // Found while resolving the contradiction above, and covered by neither
    // branch of the ruling, so it is pinned rather than left incidental.
    // `shipsString` only asks whether a status is `empty` or a misplaced
    // `source`, so `machine` -> `reviewed` ships the same bytes, and this
    // recomputation clears a flag that says otherwise.
    //
    // THE PANEL STOPPED SETTING THAT FLAG on 2026-09-11 -- `writeMarkReviewed`
    // now dirties only where the strings actually moved -- and this test is
    // unchanged by that, deliberately: the flag it clears can also have been set
    // by an ordinary edit before the rollback, or written by a build older than
    // the ruling. The subject here is the recomputation, not who set the flag.
    //
    // What that costs is a `ReleaseDoc.coverage` snapshot a publish would have
    // recorded; the statuses themselves are untouched in Firestore and every
    // in-project screen computes coverage live.
    const restored = shipped({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    const reviewed = key({
      id: 'a.b',
      translations: { en: 'Hi', tr: 'Selam' },
      status: { en: 'source', tr: 'reviewed' },
      dirty: true,
    });
    expect(recomputeDirtyFlags(restored, [reviewed], SOURCE)).toEqual([
      { id: 'a.b', dirty: false },
    ]);
  });

  it('cannot see a description or a tag, because a bundle does not carry one', () => {
    // The rule `KeyDoc.dirty` states in one sentence: dirty means something the
    // PUBLISHED BUNDLE carries changed. The type this function takes has no
    // description and no tags field, so the rule cannot be widened by accident
    // -- there is nothing here to widen it with. Pinned as a compile-time fact
    // as much as a runtime one.
    const restored = shipped({ en: { 'a.b': 'Hi' } });
    const withExtras = {
      ...key({ id: 'a.b', translations: { en: 'Hi' }, status: { en: 'source' } }),
      description: 'rewritten since v11',
      tags: ['new-tag'],
    };
    expect(recomputeDirtyFlags(restored, [withExtras], SOURCE)).toEqual([]);
  });

  it('has nothing to mark for a key deleted since the restored release', () => {
    // Its strings are in the live bundle and in no draft, and there is no
    // document to carry a flag. The count is one short until the next ordinary
    // publish removes those strings; zero is still reachable, because the count
    // is over the keys that exist.
    const restored = shipped({ en: { 'a.b': 'Hi', 'a.gone': 'Removed' } });
    const remaining = [key({ id: 'a.b', translations: { en: 'Hi' }, status: { en: 'source' } })];
    expect(recomputeDirtyFlags(restored, remaining, SOURCE)).toEqual([]);
  });

  it('returns ids in the order the keys were read, and each one once', () => {
    const restored = shipped({ en: { 'a.b': 'Hi' } });
    const keys = [
      translated('z.late', 'Z', 'Z-tr'),
      key({ id: 'a.b', translations: { en: 'Hi' }, status: { en: 'source' } }),
      translated('m.middle', 'M', 'M-tr'),
    ];
    expect(recomputeDirtyFlags(restored, keys, SOURCE)).toEqual([
      { id: 'z.late', dirty: true },
      { id: 'm.middle', dirty: true },
    ]);
  });
});

describe('shippedStrings', () => {
  it('omits an empty cell, exactly as the bundle builder does', () => {
    const partial = key({
      id: 'a.b',
      translations: { en: 'Hi', tr: '', de: 'Hallo' },
      status: { en: 'source', tr: 'empty', de: 'machine' },
    });
    expect([...shippedStrings(partial, SOURCE)]).toEqual([
      ['en', 'Hi'],
      ['de', 'Hallo'],
    ]);
  });

  it('omits a blank string whatever the status claims', () => {
    // `shipsString`'s rule: the RENDERED result is what matters, and `''` draws
    // a blank box however confidently the document is labelled `reviewed`.
    const malformed = key({
      id: 'a.b',
      translations: { en: 'Hi', tr: '' },
      status: { en: 'source', tr: 'reviewed' },
    });
    expect([...shippedStrings(malformed, SOURCE).keys()]).toEqual(['en']);
  });

  it('omits a `source` status on a locale that is not the source locale', () => {
    const malformed = key({
      id: 'a.b',
      translations: { en: 'Hi', tr: 'Selam' },
      status: { en: 'source', tr: 'source' },
    });
    expect([...shippedStrings(malformed, SOURCE).keys()]).toEqual(['en']);
  });
});
