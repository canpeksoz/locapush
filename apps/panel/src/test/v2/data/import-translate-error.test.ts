import { describe, expect, it } from 'vitest';
import { importTranslateError } from '@/v2/data/project';

describe('importTranslateError', () => {
  it('says nothing when every chunk was queued (control)', () => {
    expect(importTranslateError(null, undefined)).toBeNull();
    expect(importTranslateError(null, {})).toBeNull();
  });

  it('speaks up when a chunk failed, even though nothing was thrown', () => {
    expect(importTranslateError(null, { failure: { remaining: [] } })).toMatch(
      /auto translation did not start for all of them/,
    );
  });

  it('speaks up when the call itself threw', () => {
    expect(importTranslateError(new Error('x'), undefined)).toMatch(
      /Open Keys and press Translate/,
    );
  });
});
