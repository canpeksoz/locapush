import { cn } from '@/lib/utils';
import { projectAccent, projectInitial } from '@/project/project-identity';

/**
 * A project's coloured square with its initial.
 *
 * Both the colour and the letter are derived from the name (see `project-identity`), so the same
 * project looks the same in the list, in the shell header and in the switcher menu without any of
 * the three passing a colour to the others.
 *
 * The design paints it two ways and both are kept: the projects list uses the accent as ink on its
 * own tint, while the in-project header fills the square with the accent and reverses the letter
 * out in white.
 */
export function ProjectSquare({
  name,
  size = 'md',
  variant = 'tint',
  className,
}: {
  name: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'tint' | 'solid';
  className?: string;
}) {
  const accent = projectAccent(name);
  const sizeClass = {
    sm: 'size-5 rounded-sm text-[10px]',
    md: 'size-[26px] rounded-md text-[11px]',
    lg: 'size-9 rounded-xl text-sm',
  }[size];

  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center font-mono font-semibold',
        sizeClass,
        className,
      )}
      style={
        variant === 'solid'
          ? { color: '#FFFFFF', backgroundColor: accent.foreground }
          : { color: accent.foreground, backgroundColor: accent.background }
      }
    >
      {projectInitial(name)}
    </span>
  );
}
