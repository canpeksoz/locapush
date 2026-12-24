import type { ComponentProps, ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import { cn } from '@/lib/utils';
import { Kbd } from './kbd';

/**
 * Guideline row "Button": primary, secondary, ghost, destructive, icon; sizes
 * sm 28, md 32, lg 40; optional `kbd` hint inside. Geometry from the Main
 * artboard: 6px radius, 1px border on every variant (transparent on ghost) so
 * variants line up, 500 weight, 12/13/14px text.
 */
export const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-control border font-medium whitespace-nowrap',
    'transition-colors duration-150 ease-out outline-none select-none',
    'focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/30',
    'disabled:cursor-not-allowed aria-disabled:cursor-not-allowed',
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        primary: [
          'border-primary bg-primary text-primary-foreground hover:border-primary-hover hover:bg-primary-hover',
          // Main artboard: a disabled primary is tinted, not faded, and stays legible.
          'disabled:border-primary-tint-strong disabled:bg-primary-tint-strong disabled:text-primary-ink',
        ],
        secondary: [
          'border-border-strong bg-card text-foreground hover:bg-accent',
          'disabled:text-muted-foreground disabled:hover:bg-card',
        ],
        ghost: [
          'border-transparent bg-transparent text-foreground hover:bg-accent',
          'disabled:text-muted-foreground disabled:hover:bg-transparent',
        ],
        destructive: [
          'border-destructive bg-destructive text-destructive-foreground hover:opacity-90',
          'disabled:opacity-50',
        ],
        /** A text action in primary ink, e.g. "Use sample project". */
        link: [
          'border-transparent bg-transparent text-primary-ink hover:underline underline-offset-4',
          'disabled:text-muted-foreground disabled:no-underline',
        ],
      },
      size: {
        sm: 'h-7 px-2.5 text-[12px]',
        md: 'h-8 px-3 text-[13px]',
        lg: 'h-10 px-4 text-[14px]',
      },
      icon: {
        true: 'px-0',
        false: '',
      },
    },
    compoundVariants: [
      { icon: true, size: 'sm', className: 'w-7' },
      { icon: true, size: 'md', className: 'w-8' },
      { icon: true, size: 'lg', className: 'w-10' },
    ],
    defaultVariants: { variant: 'secondary', size: 'md', icon: false },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Square icon-only button. Give it an `aria-label`. */
  icon?: boolean;
  /** Shortcut hint shown inside the button, e.g. `kbd="N"` on "New key". */
  kbd?: ReactNode;
  /** Render the child element (e.g. a router `Link`) with button styling. */
  asChild?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon = false,
  kbd,
  asChild = false,
  type,
  className,
  children,
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size, icon }), kbd != null && 'pr-2', className);
  if (asChild) {
    return (
      <Slot.Root data-slot="button" data-variant={variant} className={classes} {...props}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <button
      data-slot="button"
      data-variant={variant}
      // A button inside a form must not submit it by accident.
      type={type ?? 'button'}
      className={classes}
      {...props}
    >
      {children}
      {kbd != null && (
        <Kbd tone={variant === 'primary' ? 'onPrimary' : 'default'} aria-hidden="true">
          {kbd}
        </Kbd>
      )}
    </button>
  );
}
