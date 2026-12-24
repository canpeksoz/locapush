/**
 * The release diff, measured over the published bundles of two versions.
 *
 * Every case here is stated as "what an app would experience", because that is
 * what the diff claims to describe: the numbers in the release history are
 * about the artefact that shipped, not about which documents somebody touched.
 */

import { describe, expect, it } from 'vitest';
import { computeReleaseDiff, type LocaleStrings } from '../../src/publish/diff';

function bundles(entries: Record<string, Record<string, string>>): LocaleStrings {
  return new Map(Object.entries(entries));
}

describe('computeReleaseDiff', () => {
  it('counts everything as added for a first release', () => {
    const next = bundles({ en: { 'a.b': 'Hi', 'a.c': 'Bye' }, tr: { 'a.b': 'Selam' } });
    expect(computeReleaseDiff(new Map(), next)).toEqual({ added: 2, changed: 0, removed: 0 });
  });

  it('counts nothing when nothing changed', () => {
    const same = bundles({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    expect(
      computeReleaseDiff(same, bundles({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } })),
    ).toEqual({ added: 0, changed: 0, removed: 0 });
  });

  it('counts a key ONCE however many locales of it changed', () => {
    // The unit is keys, so this agrees with the "23 unpublished changes" the
    // panel showed before the button was pressed (A3). A cell count would say 3.
    const previous = bundles({
      en: { 'a.b': 'Hi' },
      tr: { 'a.b': 'Selam' },
      de: { 'a.b': 'Hallo' },
    });
    const next = bundles({ en: { 'a.b': 'Hey' }, tr: { 'a.b': 'Merhaba' }, de: { 'a.b': 'Hi' } });
    expect(computeReleaseDiff(previous, next)).toEqual({ added: 0, changed: 1, removed: 0 });
  });

  it('counts a key as changed when a locale GAINED it', () => {
    // The app used to fall back to the source string for `tr` and now renders a
    // translation: that is a change to what ships.
    const previous = bundles({ en: { 'a.b': 'Hi' }, tr: {} });
    const next = bundles({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    expect(computeReleaseDiff(previous, next)).toEqual({ added: 0, changed: 1, removed: 0 });
  });

  it('counts a key as changed when a locale LOST it', () => {
    // A translation that went back to `empty` is dropped from that locale's
    // file, so the app starts falling back. Also a change.
    const previous = bundles({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    const next = bundles({ en: { 'a.b': 'Hi' }, tr: {} });
    expect(computeReleaseDiff(previous, next)).toEqual({ added: 0, changed: 1, removed: 0 });
  });

  it('counts a key as removed only when it is gone from every locale', () => {
    const previous = bundles({ en: { 'a.b': 'Hi', 'a.c': 'Bye' }, tr: { 'a.b': 'Selam' } });
    const next = bundles({ en: { 'a.b': 'Hi' }, tr: { 'a.b': 'Selam' } });
    expect(computeReleaseDiff(previous, next)).toEqual({ added: 0, changed: 0, removed: 1 });
  });

  it('reports all three at once', () => {
    const previous = bundles({ en: { keep: 'k', edit: 'before', drop: 'd' } });
    const next = bundles({ en: { keep: 'k', edit: 'after', fresh: 'f' } });
    expect(computeReleaseDiff(previous, next)).toEqual({ added: 1, changed: 1, removed: 1 });
  });

  it('is not symmetric: reversing the arguments swaps added and removed', () => {
    // The guard against a diff that quietly measured a set difference: a
    // release that added a key and one that removed it are different events.
    const before = bundles({ en: { 'a.b': 'Hi' } });
    const after = bundles({ en: { 'a.b': 'Hi', 'a.c': 'New' } });
    expect(computeReleaseDiff(before, after)).toEqual({ added: 1, changed: 0, removed: 0 });
    expect(computeReleaseDiff(after, before)).toEqual({ added: 0, changed: 0, removed: 1 });
  });

  it('sees a locale that was dropped from the project entirely as a change per key', () => {
    const previous = bundles({ en: { 'a.b': 'Hi' }, de: { 'a.b': 'Hallo' } });
    const next = bundles({ en: { 'a.b': 'Hi' } });
    expect(computeReleaseDiff(previous, next)).toEqual({ added: 0, changed: 1, removed: 0 });
  });
});
