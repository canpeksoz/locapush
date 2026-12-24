import { describe, expect, it } from 'vitest';

import {
  DEFAULT_AUTO_RETRANSLATE_OUTDATED,
  DEFAULT_MT_MODEL,
  KEY_NAME_PATTERN,
  isProjectArchived,
  isValidKeyName,
  mtQueueDocId,
  namespaceOf,
  releaseDocId,
} from '../src/firestore';

describe('releaseDocId', () => {
  it('zero-pads to six digits so release ids sort lexically', () => {
    expect(releaseDocId(12)).toBe('000012');
    expect(releaseDocId(1)).toBe('000001');
    expect(releaseDocId(0)).toBe('000000');
    expect(releaseDocId(999999)).toBe('999999');
  });

  it('does not truncate a version wider than the padding', () => {
    expect(releaseDocId(1234567)).toBe('1234567');
  });
});

describe('isProjectArchived', () => {
  it('is true only for a literal true', () => {
    expect(isProjectArchived({ archived: true })).toBe(true);
  });

  it('treats absent, false and a wrong-typed value as active, so nothing is hidden by accident', () => {
    expect(isProjectArchived({})).toBe(false);
    expect(isProjectArchived({ archived: false })).toBe(false);
    expect(isProjectArchived({ archived: 'true' as unknown as boolean })).toBe(false);
  });
});

describe('mtQueueDocId', () => {
  it('joins key and locale so a repeat request collapses onto the same document', () => {
    expect(mtQueueDocId('app.home.title', 'tr')).toBe('app.home.title:tr');
  });
});

describe('isValidKeyName', () => {
  it('accepts dotted lowercase names with underscores inside segments', () => {
    for (const name of ['app.home.title', 'app.cart.items_count', 'app', 'a1.b2_c3']) {
      expect(isValidKeyName(name), name).toBe(true);
    }
  });

  it('rejects uppercase, empty segments, stray separators and spaces', () => {
    for (const name of ['App.Home', 'app..home', 'app.home.', 'app home', '.app', '', 'app-home']) {
      expect(isValidKeyName(name), name).toBe(false);
    }
  });

  it('anchors the pattern at both ends', () => {
    expect(KEY_NAME_PATTERN.test('app.home\nApp')).toBe(false);
  });
});

describe('namespaceOf', () => {
  it('is the first dotted segment', () => {
    expect(namespaceOf('app.home.title')).toBe('app');
    expect(namespaceOf('checkout.button')).toBe('checkout');
  });

  it('is the whole name when there is no dot', () => {
    expect(namespaceOf('welcome')).toBe('welcome');
  });
});

describe('project defaults', () => {
  it('translates with Sonnet and does not re-translate outdated strings unasked', () => {
    expect(DEFAULT_MT_MODEL).toBe('claude-sonnet-5');
    expect(DEFAULT_AUTO_RETRANSLATE_OUTDATED).toBe(false);
  });
});
