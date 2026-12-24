/**
 * The grid's geometry, exactly as the design computes it.
 *
 * The column template is not derived from a scale: with two target locales the
 * key column is 320px and the three text columns share the rest equally; with
 * one, the key column grows to 340px and the source column takes 1.1 of the
 * remaining two shares, because a lone target column would otherwise read as
 * wider than the string it translates.
 */

/** Row padding is a density token. `compact` is the default and the only one M1 ships. */
export const ROW_PADDING_PX = { compact: 7, comfortable: 11 } as const;

export type Density = keyof typeof ROW_PADDING_PX;

export const DEFAULT_DENSITY: Density = 'compact';

/** Grid template for the checkbox, key, source and target columns. */
export function gridTemplateColumns(targetCount: number): string {
  return targetCount >= 2 ? '36px 320px 1fr 1fr 1fr' : '36px 340px 1.1fr 1fr';
}

/**
 * The virtualiser's starting guess: 7px padding, a 12.5px mono key name, a
 * 11.5px description line and the hairline rule. Rows are measured for real
 * once they mount, so this only has to be close enough that the first paint
 * does not jump.
 */
export const ESTIMATED_ROW_HEIGHT_PX = 52;

/** How many rows outside the viewport stay mounted, so scrolling never shows a gap. */
export const ROW_OVERSCAN = 8;

/** The design shows at most two locale columns at once and never all 55. */
export const MAX_VISIBLE_LOCALES = 2;
