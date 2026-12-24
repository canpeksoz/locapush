import { useState, type ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { useOptionalResolvedTheme } from '@/theme/theme-context';
import type { ResolvedTheme } from '@/theme/theme';
import { PortalContainerContext } from './root-context';

export interface UiRootProps extends ComponentProps<'div'> {
  /**
   * Force a theme for this subtree (the /dev/ui page renders both side by
   * side). Omitted: the `ThemeProvider`'s resolved theme, or light without one.
   */
  theme?: ResolvedTheme;
}

/**
 * The boundary of the redesigned UI. Everything inside reads the v2 tokens
 * (src/styles/tokens.css is scoped to `[data-ui='v2']`), the v2 fonts, and the
 * theme written on this element.
 */
export function UiRoot({ theme, className, children, ...props }: UiRootProps) {
  const contextTheme = useOptionalResolvedTheme();
  const resolved = theme ?? contextTheme ?? 'light';
  const [container, setContainer] = useState<HTMLDivElement | null>(null);

  return (
    <div
      ref={setContainer}
      data-ui="v2"
      data-theme={resolved}
      className={cn('antialiased', className)}
      {...props}
    >
      <PortalContainerContext value={container}>{children}</PortalContainerContext>
    </div>
  );
}
