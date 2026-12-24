import { useProject } from '@/project/project-context';

/**
 * A tab that has a route and a header but no screen yet.
 *
 * It names the milestone that builds it rather than saying "coming soon": M1 wires all four tabs
 * so the shell can be finished and walked, and anyone who lands here should be able to tell
 * whether this is a bug or a schedule. It reads the project out of context on purpose — an empty
 * placeholder would not prove that the shell actually provides one.
 */
export function MilestonePlaceholder({
  title,
  milestone,
  description,
}: {
  title: string;
  milestone: string;
  description: string;
}) {
  const { project } = useProject();

  return (
    <section className="mx-auto max-w-[560px] px-6 py-20 text-center">
      <p className="text-subtle-foreground font-mono text-[10.5px] font-semibold tracking-[.5px] uppercase">
        {milestone}
      </p>
      <h1 className="mt-1.5 text-[15px] font-semibold">{title}</h1>
      <p className="text-muted-foreground mx-auto mt-1.5 max-w-[380px] text-[12.5px] leading-relaxed">
        {description}
      </p>
      <p className="text-faint mt-4 text-[11.5px]">
        {project.name} · {project.locales.length} target locales
      </p>
    </section>
  );
}
