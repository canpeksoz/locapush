/**
 * The integration docs, as a tab of the project.
 *
 * BEHIND AUTH, deliberately and for now. It sits inside `RequireAuth` and `ProjectShell` like every
 * other tab, because it renders THIS project's values — its id, its source locale, its locale count
 * — and those come from the project document a member is already reading.
 *
 * WHAT MAKING IT PUBLIC WOULD TAKE, recorded here because it matters if this is ever sold and
 * because the answer is smaller than it looks: nothing in the content is secret (the bundle URLs
 * are public by design, and the project id is inside every one of them anyway), so the work is not
 * access control. It is (1) a second entry point outside `RequireAuth` in `App.tsx` — hosting
 * already rewrites every path to `index.html`, so no hosting change — and (2) a values-less
 * rendering: `integrationValues` needs a `ProjectDoc` today, and a public page would need
 * placeholder values and a `useProject()` that is allowed to be absent. The content tree itself
 * needs no change at all.
 */

import { IntegrationPanel } from '@/integration/IntegrationPanel';
import { integrationValues } from '@/integration/values';
import { useProject } from '@/project/project-context';

export function DocsScreen() {
  const { projectId, project } = useProject();
  const values = integrationValues(projectId, project);

  return (
    <section className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[760px] flex-col gap-5 px-6 pt-9 pb-12">
        <div>
          <h1 className="mb-1 text-[17px] font-semibold">Integration</h1>
          <p className="text-muted-foreground text-[12.5px] leading-relaxed">
            How an app reads what this project publishes. The values below are this project&rsquo;s
            real ones, and each is checked against the deployment by a test — a page that told you a
            URL we do not serve would be the same failure as a stale record.
          </p>
        </div>

        <IntegrationPanel values={values} platform={project.platform} openFirstSection />
      </div>
    </section>
  );
}
