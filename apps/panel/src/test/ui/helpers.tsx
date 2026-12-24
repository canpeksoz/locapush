import type { ReactElement } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import axe from 'axe-core';
import { expect } from 'vitest';
import type { ResolvedTheme } from '@/theme/theme';
import { UiRoot } from '@/ui/root';

/*
 * jsdom lacks the layout APIs Radix's popper and roving focus touch. These are
 * inert stand-ins: nothing here asserts geometry.
 */
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (!('ResizeObserver' in globalThis)) {
  Object.assign(globalThis, { ResizeObserver: ResizeObserverStub });
}
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
}

export const THEMES: readonly ResolvedTheme[] = ['light', 'dark'];

/** Render inside a v2 root forced to `theme`, and prove the root carries it. */
export function renderInTheme(ui: ReactElement, theme: ResolvedTheme): RenderResult {
  const result = render(<UiRoot theme={theme}>{ui}</UiRoot>);
  const root = result.container.querySelector('[data-ui="v2"]');
  expect(root).toHaveAttribute('data-theme', theme);
  return result;
}

/**
 * Run axe over `node` and fail with the rule ids and targets of every
 * violation. Colour contrast is not computable in jsdom (no layout, no
 * cascade), so axe reports it as incomplete rather than passing it; contrast
 * is checked against the token values in tokens.test.ts instead.
 */
export async function expectNoAxeViolations(node: Element = document.body): Promise<void> {
  const results = await axe.run(node, {
    rules: {
      // A component rendered alone is not a page: landmarks are the page's job.
      region: { enabled: false },
    },
  });
  const summary = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(summary).toEqual([]);
}
