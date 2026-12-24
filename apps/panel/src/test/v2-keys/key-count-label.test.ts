import { describe, expect, it } from 'vitest';
import { keyCountLabel } from '@/v2/pages/keys/shared';

describe('keyCountLabel', () => {
  it('says "1 key", not "1 keys" (production walk, 2026-11-10)', () => {
    expect(keyCountLabel(1, 1)).toBe('1 key');
    expect(keyCountLabel(0, 1)).toBe('0 of 1 key');
  });

  it('keeps the plural everywhere else (control)', () => {
    expect(keyCountLabel(0, 0)).toBe('0 keys');
    expect(keyCountLabel(544, 544)).toBe('544 keys');
    expect(keyCountLabel(12, 5000)).toBe('12 of 5,000 keys');
  });
});
