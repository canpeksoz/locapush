/**
 * The v2 token file, held to the design's tokens.json, to its own dark block,
 * to WCAG AA, and to its scope.
 *
 * jsdom does not load CSS, so a component test cannot see a colour. These
 * assertions read tokens.css off disk instead. Every extraction is asserted to
 * have found something before it is compared, so a regex that silently matches
 * nothing cannot make two empty maps equal.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PANEL = resolve(process.cwd());
const css = readFileSync(resolve(PANEL, 'src/styles/tokens.css'), 'utf8');
const designTokens = JSON.parse(
  readFileSync(resolve(PANEL, '../../design/export/design/tokens.json'), 'utf8'),
) as { light: Record<string, string>; dark: Record<string, string> };

/** The declarations of the first block whose selector list starts with `selector`. */
function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector}`);
  expect(start, `selector ${selector} not found`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  const body = css.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
  const vars = new Map<string, string>();
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    vars.set(match[1]!, match[2]!.trim().toLowerCase());
  }
  expect(vars.size, `no variables parsed from ${selector}`).toBeGreaterThan(40);
  return vars;
}

const light = block("[data-ui='v2'] {");
const dark = block("[data-ui='v2'][data-theme='dark'],");

/** Brief 3.3 / Main artboard: green TEXT is #1A7F45 in light; #1F8A4C moves to `--success-dot`. */
const SUPERSEDED: Record<string, Record<string, string>> = {
  light: { '--success': '#1a7f45' },
  dark: {},
};

describe('tokens.css', () => {
  it('carries every light and dark value from design tokens.json', () => {
    for (const [theme, vars] of [
      ['light', light],
      ['dark', dark],
    ] as const) {
      const expected = Object.entries(designTokens[theme]);
      expect(expected.length).toBeGreaterThan(20);
      for (const [name, value] of expected) {
        const want = SUPERSEDED[theme]![name] ?? value.toLowerCase();
        expect(vars.get(name), `${theme} ${name}`).toBe(want);
      }
    }
    expect(light.get('--success-dot')).toBe('#1f8a4c');
  });

  it('gives the dark theme a value for every themed light variable', () => {
    // Fonts and the code block are deliberately theme-independent.
    const themed = [...light.keys()].filter(
      (name) => !name.startsWith('--font-') && !name.startsWith('--code-'),
    );
    const missing = themed.filter((name) => !dark.has(name));
    expect(missing).toEqual([]);
  });

  it('defines the new names the brief requires', () => {
    for (const name of ['--success', '--warning', '--faint', '--border-strong', '--primary-tint']) {
      expect(light.has(name), name).toBe(true);
      expect(dark.has(name), name).toBe(true);
    }
    for (const status of ['source', 'empty', 'machine', 'reviewed', 'outdated', 'attention']) {
      for (const suffix of ['', '-foreground', '-dot']) {
        expect(light.has(`--status-${status}${suffix}`), `${status}${suffix}`).toBe(true);
        expect(dark.has(`--status-${status}${suffix}`), `${status}${suffix}`).toBe(true);
      }
    }
  });

  it('never declares a variable outside the v2 scope, so the old UI cannot change', () => {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...withoutComments.matchAll(/([^{}@;]+)\{/g)]
      .map((match) => match[1]!.trim())
      .filter((selector) => selector !== '' && !selector.startsWith('@'));
    expect(selectors.length).toBeGreaterThan(2);
    for (const selector of selectors) {
      // @theme / @media bodies are handled by the filter above; any rule
      // selector must mention the v2 root in every comma-separated part.
      if (selector === 'theme inline' || selector.startsWith('media')) continue;
      for (const part of selector.split(',')) {
        expect(part, `selector "${part.trim()}" escapes [data-ui='v2']`).toContain(
          "[data-ui='v2']",
        );
      }
    }
  });
});

function luminance(hex: string): number {
  const n = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(n.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/**
 * A variable's colour, following `var(--x)` references inside the same block (the dark values of
 * the old palette's six reuse other dark tokens). Fails loudly rather than return a non-colour.
 */
function colour(vars: Map<string, string>, name: string, seen: string[] = []): string {
  const value = vars.get(name);
  expect(value, `${name} is not declared`).toBeDefined();
  const ref = /^var\((--[\w-]+)\)$/.exec(value!);
  if (ref !== null) {
    expect(seen, `var() cycle at ${name}`).not.toContain(name);
    return colour(vars, ref[1]!, [...seen, name]);
  }
  expect(value, `${name} is not a #rrggbb colour`).toMatch(/^#[0-9a-f]{6}$/);
  return value!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Text-on-surface pairs the components actually draw. Each must reach 4.5:1 (AA body text). */
const TEXT_PAIRS: [fg: string, bg: string][] = [
  ['--foreground', '--background'],
  ['--foreground', '--card'],
  ['--muted-foreground', '--card'],
  ['--muted-foreground', '--background'],
  ['--subtle-foreground', '--subtle'],
  ['--primary-foreground', '--primary'],
  ['--primary-ink', '--primary-tint'],
  ['--primary-ink', '--primary-tint-strong'],
  ['--destructive-foreground', '--destructive'],
  ['--destructive', '--destructive-tint'],
  ['--success-foreground', '--success-tint'],
  ['--success', '--card'],
  ['--warning-foreground', '--warning-tint'],
  ['--inverse-foreground', '--inverse'],
  ['--inverse-muted', '--inverse'],
  ['--inverse-link', '--inverse'],
  ['--status-source-foreground', '--status-source'],
  ['--status-empty-foreground', '--status-empty'],
  ['--status-machine-foreground', '--status-machine'],
  ['--status-reviewed-foreground', '--status-reviewed'],
  ['--status-outdated-foreground', '--status-outdated'],
  ['--status-attention-foreground', '--status-attention'],
  // The old palette's six (ruling 2026-11-09 #3): the RTL and platform pills, the platform
  // text the import drop zone draws on a card, and the text on a selected row or export card.
  ['--rtl-badge-foreground', '--rtl-badge'],
  ['--platform-badge-foreground', '--platform-badge'],
  ['--platform-badge-foreground', '--card'],
  ['--foreground', '--row-selected'],
  ['--muted-foreground', '--row-selected'],
];

/** The old palette's six: declared in both themes, never an unresolved light fallback in dark. */
const CARRIED_OVER = [
  '--rtl-badge',
  '--rtl-badge-foreground',
  '--platform-badge',
  '--platform-badge-foreground',
  '--row-selected',
  '--border-rule',
];

describe('contrast (WCAG AA, both themes)', () => {
  for (const [theme, vars] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it(`${theme}: every text pair reaches 4.5:1`, () => {
      const failures = TEXT_PAIRS.map(([fg, bg]) => {
        const ratio = contrast(colour(vars, fg), colour(vars, bg));
        return { pair: `${fg} on ${bg}`, ratio: Math.round(ratio * 100) / 100 };
      }).filter(({ ratio }) => ratio < 4.5);
      expect(failures).toEqual([]);
    });
  }

  it("the old palette's six have a dark value of their own, darker than their light one", () => {
    for (const name of CARRIED_OVER) {
      expect(light.has(name), `light ${name}`).toBe(true);
      expect(dark.has(name), `dark ${name}`).toBe(true);
    }
    // Control that the dark block really answers for them: each dark SURFACE is darker than the
    // light one (a dark block that repeated the light values, or a missing one falling back to
    // index.css :root, would draw a light pill on a dark page), and each dark TEXT lighter.
    for (const name of ['--rtl-badge', '--platform-badge', '--row-selected', '--border-rule']) {
      expect(luminance(colour(dark, name)), name).toBeLessThan(luminance(colour(light, name)));
    }
    for (const name of ['--rtl-badge-foreground', '--platform-badge-foreground']) {
      expect(luminance(colour(dark, name)), name).toBeGreaterThan(luminance(colour(light, name)));
    }
    // The pills stay told apart in dark, as they are in light.
    expect(colour(dark, '--rtl-badge')).not.toBe(colour(dark, '--platform-badge'));
    expect(colour(dark, '--rtl-badge-foreground')).not.toBe(
      colour(dark, '--platform-badge-foreground'),
    );
  });

  it('the control: the light pills on the DARK card would fail, so the dark values matter', () => {
    // What a dark page drew before: the light pill text on its light tint is fine, but the platform
    // text the drop zone puts straight on a card is unreadable on the dark card.
    expect(
      contrast(colour(light, '--platform-badge-foreground'), colour(dark, '--card')),
    ).toBeLessThan(4.5);
    expect(
      contrast(colour(dark, '--platform-badge-foreground'), colour(dark, '--card')),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('the code block reaches AA on its own surface (same in both themes)', () => {
    for (const fg of ['--code-foreground', '--code-muted', '--code-accent', '--code-string']) {
      expect(contrast(light.get(fg)!, light.get('--code-surface')!), fg).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it('the control: the superseded #1F8A4C green really is below AA as text on white', () => {
    // If this ever passes, the reason for the #1A7F45 split is gone.
    expect(contrast('#1f8a4c', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#1a7f45', '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
});
