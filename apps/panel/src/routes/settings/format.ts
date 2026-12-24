/** The two formatters every Settings card shares, so two files cannot disagree about a number. */

import { resolveLocale } from '@locapush/shared';

/** English name for a code, falling back to the code when the registry has never heard of it. */
export function localeName(code: string): string {
  return resolveLocale(code)?.englishName ?? code;
}

export function count(n: number): string {
  return n.toLocaleString('en-US');
}
