import { afterEach, describe, expect, it } from 'vitest';
import { setUiV2, uiV2, UI_V2_STORAGE_KEY } from '@/flags';

/** A storage whose every access throws, which is what a locked-down webview hands back. */
const brokenStorage = {
  getItem(): string | null {
    throw new Error('SecurityError: access denied');
  },
  setItem(): void {
    throw new Error('QuotaExceededError');
  },
  removeItem(): void {
    throw new Error('SecurityError: access denied');
  },
};

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

afterEach(() => {
  window.localStorage.clear();
});

describe('uiV2', () => {
  it('is off when neither the build nor the browser says otherwise', () => {
    expect(uiV2({}, memoryStorage())).toBe(false);
  });

  it('is on when the build says exactly "true"', () => {
    expect(uiV2({ VITE_UI_V2: 'true' }, memoryStorage())).toBe(true);
  });

  it('ignores any other build value, so a typo cannot ship the new UI', () => {
    for (const value of ['1', 'TRUE', 'yes', 'false', '']) {
      expect(uiV2({ VITE_UI_V2: value }, memoryStorage())).toBe(false);
    }
  });

  it('is on when this browser stored "1" or "true"', () => {
    expect(uiV2({}, memoryStorage({ [UI_V2_STORAGE_KEY]: '1' }))).toBe(true);
    expect(uiV2({}, memoryStorage({ [UI_V2_STORAGE_KEY]: 'true' }))).toBe(true);
  });

  it('ignores any other stored value', () => {
    for (const value of ['0', 'false', 'on', '']) {
      expect(uiV2({}, memoryStorage({ [UI_V2_STORAGE_KEY]: value }))).toBe(false);
    }
  });

  it('reads as off, not as a crash, when storage throws', () => {
    expect(() => uiV2({}, brokenStorage)).not.toThrow();
    expect(uiV2({}, brokenStorage)).toBe(false);
    // ...and a build that ships the flag on is not turned off by broken storage.
    expect(uiV2({ VITE_UI_V2: 'true' }, brokenStorage)).toBe(true);
  });

  it('reads the real window.localStorage when called with no arguments', () => {
    // Control: the default path must actually look at the browser, or the runtime toggle is inert.
    expect(uiV2()).toBe(false);
    window.localStorage.setItem(UI_V2_STORAGE_KEY, '1');
    expect(uiV2()).toBe(true);
  });
});

describe('setUiV2', () => {
  it('turns the flag on and off again in this browser', () => {
    expect(setUiV2(true)).toBe(true);
    expect(window.localStorage.getItem(UI_V2_STORAGE_KEY)).toBe('1');
    expect(uiV2()).toBe(true);

    expect(setUiV2(false)).toBe(true);
    expect(window.localStorage.getItem(UI_V2_STORAGE_KEY)).toBeNull();
    expect(uiV2()).toBe(false);
  });

  it('reports a refused write instead of throwing', () => {
    expect(setUiV2(true, brokenStorage)).toBe(false);
    expect(setUiV2(false, brokenStorage)).toBe(false);
  });

  it('reports false when there is no storage at all', () => {
    expect(setUiV2(true, null)).toBe(false);
    expect(uiV2({}, null)).toBe(false);
  });
});
