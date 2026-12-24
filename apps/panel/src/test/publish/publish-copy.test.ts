import { describe, expect, it } from 'vitest';
import type { KeyState } from '@locapush/shared';
import { readOutcome } from '@/routes/publish/publish-callables';
import {
  describeReleaseOutcome,
  omittedTargetLocales,
  publishConsequence,
  untranslatedTargetsConsequence,
} from '@/routes/publish/publish-copy';

/**
 * The sentences the screen says about a release.
 *
 * Worth their own suite because two of them are the only place a real behaviour
 * is explained to the person using it: that publishing an unchanged project
 * still costs every installed app a download, and that a rollback can INCREASE
 * the unpublished count.
 */

describe('publishConsequence', () => {
  const base = { keyCount: 1284, unpublishedCount: 23, publishedVersion: 14, sourceLocale: 'en' };

  it('is the artboard sentence, with the real count and the source language named', () => {
    expect(publishConsequence(base)).toBe(
      'Pushes 23 changes over the air. Apps pick it up on next launch. Untranslated strings fall back to English.',
    );
  });

  it('agrees the noun with the number', () => {
    expect(publishConsequence({ ...base, unpublishedCount: 1 })).toContain('Pushes 1 change over');
  });

  it('names the source language, not the code', () => {
    expect(publishConsequence({ ...base, sourceLocale: 'tr' })).toContain('fall back to Turkish');
  });

  it('does not count changes for a project that has never published', () => {
    // Every key of a never-published project is unpublished, whatever the dirty
    // flags happen to hold, so "0 changes" would be a lie in both directions.
    expect(publishConsequence({ ...base, publishedVersion: 0, unpublishedCount: 0 })).toBe(
      'Publishes all 1,284 keys over the air for the first time. Apps pick it up on next launch. Untranslated strings fall back to English.',
    );
  });

  it('explains why an unchanged project is not published again', () => {
    expect(publishConsequence({ ...base, unpublishedCount: 0 })).toContain(
      'which every installed app would download',
    );
  });

  it('sends someone with no keys to the place keys come from', () => {
    expect(publishConsequence({ ...base, keyCount: 0, unpublishedCount: 0 })).toBe(
      'This project has no keys yet. Add or import some before publishing.',
    );
  });
});

describe('describeReleaseOutcome', () => {
  const published = {
    version: 15,
    publishedAt: '2026-09-10T12:00:00.000Z',
    locales: ['en', 'tr', 'ar'],
    keyCount: 1284,
    diff: { added: 3, changed: 6, removed: 1 },
    clearedDirtyKeys: 23,
  };

  it('reports a publish in the numbers the server measured', () => {
    expect(describeReleaseOutcome(published, [])).toBe(
      'Published v15 — 1,284 keys in 3 locale files, the source included, 3 added, 6 changed and 1 removed. 23 keys no longer wait to be published. Apps pick it up on next launch.',
    );
  });

  it('says so when a release moved no keys at all', () => {
    expect(
      describeReleaseOutcome({ ...published, diff: { added: 0, changed: 0, removed: 0 } }, []),
    ).toContain('no keys added, changed or removed');
  });

  it('declines to name a version the server did not send one for', () => {
    // `readOutcome` reads a missing version as 0; printing `v0` would name a
    // release that cannot exist.
    expect(describeReleaseOutcome({ ...published, version: 0 }, [])).toContain(
      'Published a new version',
    );
  });

  it('reports a rollback as a NEW version carrying an old one, per decision A4', () => {
    expect(
      describeReleaseOutcome(
        {
          ...published,
          version: 15,
          keyCount: 1240,
          clearedDirtyKeys: 1,
          markedDirtyKeys: 41,
          rolledBackTo: 11,
        },
        [],
      ),
    ).toBe(
      'Rolled back to v11, published as v15 — 1,240 keys in 3 locale files, the source included. 41 keys are unpublished again, because the draft has moved past what this release restores, and 1 key now matches what is live again. Apps pick it up on next launch.',
    );
  });

  it('names the count going UP, which is the half a rollback surprises people with', () => {
    const text = describeReleaseOutcome(
      {
        ...published,
        clearedDirtyKeys: 0,
        markedDirtyKeys: 41,
        rolledBackTo: 11,
      },
      [],
    );
    expect(text).toContain('41 keys are unpublished again');
    expect(text).not.toContain('match what is live again');
  });

  it('does not claim movement when a rollback changed no flags', () => {
    expect(
      describeReleaseOutcome(
        {
          ...published,
          clearedDirtyKeys: 0,
          markedDirtyKeys: 0,
          rolledBackTo: 11,
        },
        [],
      ),
    ).toContain('The unpublished count is unchanged.');
  });
});

describe('readOutcome', () => {
  it('keeps a well-formed response exactly as it arrived', () => {
    const wire = {
      version: 15,
      publishedAt: '2026-09-10T12:00:00.000Z',
      locales: ['en', 'tr'],
      keyCount: 1284,
      diff: { added: 3, changed: 6, removed: 1 },
      clearedDirtyKeys: 23,
      markedDirtyKeys: 41,
      rolledBackTo: 11,
    };
    expect(readOutcome(wire)).toEqual(wire);
  });

  it('does not let a response the server never sent become a number on screen', () => {
    // `httpsCallable` types its response by ASSERTION and never checks it, so a
    // deploy whose shape had moved would otherwise flow straight into
    // "Published vundefined — undefined keys". Every count falls back to 0 and
    // the version's 0 is what makes `describeReleaseOutcome` decline to name one.
    const outcome = readOutcome({ version: 'fifteen', diff: null, locales: 'en' });
    expect(outcome.version).toBe(0);
    expect(outcome.keyCount).toBe(0);
    expect(outcome.locales).toEqual([]);
    expect(outcome.diff).toEqual({ added: 0, changed: 0, removed: 0 });
    expect(outcome.clearedDirtyKeys).toBe(0);
    expect(describeReleaseOutcome(outcome, [])).not.toContain('undefined');
  });

  it('reads a missing rollback field as absent, not as a rollback to v0', () => {
    const outcome = readOutcome({ version: 15, clearedDirtyKeys: 2 });
    expect(outcome.rolledBackTo).toBeUndefined();
    expect(outcome.markedDirtyKeys).toBeUndefined();
    expect(describeReleaseOutcome(outcome, [])).toContain('Published v15');
  });

  it('survives a response that is not an object at all', () => {
    expect(readOutcome(null).version).toBe(0);
    expect(readOutcome('nope').keyCount).toBe(0);
  });
});

/**
 * What the screen says about a target locale that will not be in the bundle.
 *
 * The behaviour it explains is the product owner's decision of 2026-09-15: a published bundle
 * names only the locales it can actually serve, so a target no key has been translated into gets
 * no file and no manifest entry. Without these sentences the only place that shows is the
 * manifest, and "I added it in the panel and it is not in the bundle" becomes a support question.
 */
describe('untranslatedTargetsConsequence', () => {
  /** A key with one source string, plus whatever targets the case gives it. */
  function key(translations: Record<string, string>, status: KeyState['status']): KeyState {
    return {
      translations: { en: 'Hello', ...translations },
      status: { en: 'source', ...status },
    };
  }

  const base = { sourceLocale: 'en', locales: ['tr', 'nb', 'da'] };

  it('names the locales that will be missing, and says the reason expires', () => {
    expect(
      untranslatedTargetsConsequence({
        ...base,
        keys: [key({ tr: 'Merhaba' }, { tr: 'reviewed' })],
      }),
    ).toBe(
      '2 target locales will not be in the bundle — Norwegian Bokmal (nb) and Danish (da) — because nothing is translated in them yet. A locale joins the bundle as soon as it gets its first translation.',
    );
  });

  it('agrees its nouns and pronouns with a single locale', () => {
    expect(
      untranslatedTargetsConsequence({
        ...base,
        locales: ['tr', 'nb'],
        keys: [key({ tr: 'Merhaba' }, { tr: 'reviewed' })],
      }),
    ).toBe(
      '1 target locale will not be in the bundle — Norwegian Bokmal (nb) — because nothing is translated in it yet. A locale joins the bundle as soon as it gets its first translation.',
    );
  });

  it('counts rather than lists once there are more than four', () => {
    // A sentence naming 41 locales is the settings screen's locale list printed into a paragraph.
    expect(
      untranslatedTargetsConsequence({
        ...base,
        locales: ['tr', 'nb', 'da', 'fi', 'sv'],
        keys: [key({}, {})],
      }),
    ).toBe(
      '5 target locales will not be in the bundle, because nothing is translated in them yet. A locale joins the bundle as soon as it gets its first translation.',
    );
  });

  it('says nothing at all when every target ships something', () => {
    expect(
      untranslatedTargetsConsequence({
        ...base,
        keys: [
          key({ tr: 'Merhaba', nb: 'Hei' }, { tr: 'reviewed', nb: 'machine' }),
          key({ da: 'Hej' }, { da: 'outdated' }),
        ],
      }),
    ).toBe('');
  });

  it('SELF-CORRECTS on the first translated string, which is what the sentence promises', () => {
    const before = untranslatedTargetsConsequence({
      ...base,
      locales: ['nb'],
      keys: [key({ nb: '' }, { nb: 'empty' })],
    });
    const after = untranslatedTargetsConsequence({
      ...base,
      locales: ['nb'],
      keys: [key({ nb: 'Hei' }, { nb: 'machine' })],
    });
    expect(before).toContain('Norwegian Bokmal (nb)');
    expect(after).toBe('');
  });

  it('says nothing for a project with no keys, where the sentence above says what to do', () => {
    expect(untranslatedTargetsConsequence({ ...base, keys: [] })).toBe('');
  });

  it('asks what SHIPS, not what a status claims', () => {
    // A blank string under a `reviewed` status: the app would paint an empty box, so the publisher
    // omits the cell and the locale carries nothing. A count of `empty` statuses would call this
    // locale translated and promise a file that never appears.
    expect(
      untranslatedTargetsConsequence({
        ...base,
        locales: ['nb'],
        keys: [key({ nb: '' }, { nb: 'reviewed' })],
      }),
    ).toContain('Norwegian Bokmal (nb)');
  });
});

describe('what a landed release left out', () => {
  const published = {
    version: 15,
    publishedAt: '2026-09-10T12:00:00.000Z',
    locales: ['en', 'tr'],
    keyCount: 1284,
    diff: { added: 3, changed: 6, removed: 1 },
    clearedDirtyKeys: 23,
  };

  it('is a subtraction of two lists the panel already holds, with no wire field for it', () => {
    // The claim the decision rests on, checked rather than assumed: `ReleaseOutcome.locales` is
    // every locale in the bundle, `ProjectDoc.locales` is every target, and the source locale is
    // in the first and not the second.
    expect(omittedTargetLocales(['en', 'tr'], ['tr', 'nb', 'da'], 'en')).toEqual(['nb', 'da']);
    expect(omittedTargetLocales(['en', 'tr', 'nb', 'da'], ['tr', 'nb', 'da'], 'en')).toEqual([]);
  });

  it('reports the omitted targets beside the release, naming them while they are few', () => {
    expect(describeReleaseOutcome(published, ['nb', 'da'])).toBe(
      'Published v15 — 1,284 keys in 2 locale files, the source included, 3 added, 6 changed and 1 removed. 23 keys no longer wait to be published. 2 target locales are not in this release, because nothing is translated in them yet: Norwegian Bokmal (nb) and Danish (da). Apps pick it up on next launch.',
    );
  });

  it('counts them once there are more than four, and agrees the verb with one', () => {
    const many = describeReleaseOutcome(published, ['nb', 'da', 'fi', 'sv', 'is']);
    expect(many).toContain('5 target locales are not in this release');
    expect(many).not.toContain('Danish');
    expect(describeReleaseOutcome(published, ['nb'])).toContain(
      '1 target locale is not in this release, because nothing is translated in it yet: Norwegian Bokmal (nb).',
    );
  });

  it('says nothing about omissions when every target shipped', () => {
    const text = describeReleaseOutcome({ ...published, locales: ['en', 'tr', 'nb'] }, []);
    expect(text).not.toContain('not in this release');
    expect(text).toBe(
      'Published v15 — 1,284 keys in 3 locale files, the source included, 3 added, 6 changed and 1 removed. 23 keys no longer wait to be published. Apps pick it up on next launch.',
    );
  });

  it('keeps the two locale counts apart: FILES that shipped, TARGETS that did not', () => {
    // The wording settled after two unlabelled locale counts on one screen caused confusion. A
    // third number had to say what it counts too.
    const text = describeReleaseOutcome(published, ['nb', 'da']);
    expect(text).toContain('2 locale files, the source included');
    expect(text).toContain('2 target locales are not in this release');
  });

  it('says nothing about omissions after a ROLLBACK, whose absences have another reason', () => {
    // A rollback republishes an old bundle: a target missing from it may have been untranslated
    // then, or may not have been on the project at all. The subtraction cannot tell those apart,
    // and the sentence would state a reason it does not know.
    const text = describeReleaseOutcome({ ...published, markedDirtyKeys: 41, rolledBackTo: 11 }, [
      'nb',
      'da',
    ]);
    expect(text).toContain('Rolled back to v11');
    expect(text).not.toContain('not in this release');
  });
});
