import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  DEFAULT_WORKSPACE_ID,
  findLocale,
  isRtlLocale,
  LOCALES,
  type ProjectPlatform,
} from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { LocaleSearch } from '@/components/LocaleSearch';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldLabel,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Pill } from '@/components/ui/pill';
import { db } from '@/lib/firebase';
import { createProject } from '@/lib/projects';
import { platformLabel, PROJECT_PLATFORMS } from '@/project/project-identity';
import { IntegrationPanel } from '@/integration/IntegrationPanel';
import { integrationValues, type IntegrationProject } from '@/integration/values';

const DEFAULT_SOURCE_LOCALE = 'en';

/** `English · en`, the way the dialog names a locale it has already got. */
function localeLabel(code: string): string {
  const info = findLocale(code);
  return info === undefined ? code : `${info.englishName} · ${info.code}`;
}

/**
 * Creating a project.
 *
 * The two locale fields are deliberately different controls. The source locale is ONE choice out
 * of a closed list, made once and rarely changed, so it is a `<select>`; the targets are a
 * multi-selection out of sixty-odd options, which genuinely needs a search field. They used to be
 * two identical-looking search boxes doing different jobs, which was the weakest thing on this
 * screen.
 *
 * The one rule the form enforces on itself is that the source locale can never also be a target:
 * a project whose source locale is in `locales` would ask the machine translator to translate
 * English into English and would show the source column twice in the grid. It is enforced from
 * both ends — the target search never offers the source locale, and picking a source locale that
 * is currently a target DROPS it from the targets and says so.
 *
 * That drop-and-say-so is a change from the old refusal, and the control is the reason. A
 * `<select>` is a committed choice: React would snap a refused option back to the previous value,
 * leaving the field showing something the user did not pick and no clear cause. So the select
 * always displays the locale that was chosen, the conflicting target is removed for the user, and
 * a notice names what was removed and why.
 */
export function NewProjectDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [platform, setPlatform] = useState<ProjectPlatform>('flutter');
  const [sourceLocale, setSourceLocale] = useState(DEFAULT_SOURCE_LOCALE);
  const [targets, setTargets] = useState<string[]>([]);
  /** The English name of a target dropped by a source-locale change, or `null` for none. */
  const [droppedTarget, setDroppedTarget] = useState<string | null>(null);
  /** The id of the project this dialog just created, which swaps the form for the success step. */
  const [created, setCreated] = useState<string | null>(null);

  const uid = user?.uid ?? null;
  const email = user?.email ?? '';

  const create = useMutation({
    mutationFn: async () => {
      if (uid === null) throw new Error('You must be signed in to create a project.');
      return createProject(db, {
        name: name.trim(),
        platform,
        sourceLocale,
        locales: targets,
        creatorUid: uid,
        creatorEmail: email,
        // Item 1: a project is reachable only through its workspace. The old UI has no workspace
        // picker, and production has exactly one workspace (the bootstrap's), so it files every
        // new project there; the rules refuse the create unless the caller is an owner, admin or
        // developer of it.
        workspaceId: DEFAULT_WORKSPACE_ID,
      });
    },
    /*
     * THE DIALOG DOES NOT CLOSE ANY MORE, and that is the placement decision.
     *
     * Integration content was asked for as a disclosure inside the form. It cannot go there: the
     * project id does not exist until this mutation returns, so a disclosure above the submit
     * button could only print a placeholder — and a COPYABLE setup prompt containing
     * `{projectId}` is exactly the drift-shaped footgun the whole feature exists to remove.
     * Somebody would paste it, and the first thing that failed would be a 404 they had no reason
     * to connect to a placeholder.
     *
     * So the form swaps to a success step carrying the real id. It is the only place these values
     * exist before the project document can be read back, and the dialog already owns the
     * mutation, so it is also the cheapest.
     */
    onSuccess: async (projectId) => {
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      setCreated(projectId);
    },
  });

  function reset() {
    setCreated(null);
    setName('');
    setPlatform('flutter');
    setSourceLocale(DEFAULT_SOURCE_LOCALE);
    setTargets([]);
    setDroppedTarget(null);
    create.reset();
  }

  function pickSourceLocale(code: string) {
    setSourceLocale(code);
    if (!targets.includes(code)) {
      setDroppedTarget(null);
      return;
    }
    setTargets(targets.filter((entry) => entry !== code));
    setDroppedTarget(findLocale(code)?.englishName ?? code);
  }

  const canSubmit =
    name.trim() !== '' && uid !== null && !targets.includes(sourceLocale) && !create.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent aria-describedby={undefined}>
        {created !== null ? (
          <CreatedStep
            projectId={created}
            project={{ name: name.trim(), sourceLocale, locales: targets }}
            platform={platform}
            onOpen={() => {
              onOpenChange(false);
              void navigate(`/p/${created}/keys`);
            }}
          />
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSubmit) return;
              create.mutate();
            }}
          >
            <DialogHeader>
              <DialogTitle>New project</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <div>
                <FieldLabel htmlFor="new-project-name">Name</FieldLabel>
                <Input
                  id="new-project-name"
                  value={name}
                  autoComplete="off"
                  placeholder="Loop — Habit Tracker"
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                />
              </div>

              <div>
                <FieldLabel htmlFor="new-project-platform">Platform</FieldLabel>
                <select
                  id="new-project-platform"
                  className="border-input bg-muted w-full rounded-md border px-2.5 py-1.5 text-[12.5px]"
                  value={platform}
                  onChange={(event) => {
                    setPlatform(event.target.value as ProjectPlatform);
                  }}
                >
                  {PROJECT_PLATFORMS.map((value) => (
                    <option key={value} value={value}>
                      {platformLabel(value)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <FieldLabel htmlFor="new-project-source-locale">Source locale</FieldLabel>
                <select
                  id="new-project-source-locale"
                  className="border-input bg-muted w-full rounded-md border px-2.5 py-1.5 text-[12.5px]"
                  value={sourceLocale}
                  onChange={(event) => {
                    pickSourceLocale(event.target.value);
                  }}
                >
                  {LOCALES.map((locale) => (
                    <option key={locale.code} value={locale.code}>
                      {localeLabel(locale.code)}
                    </option>
                  ))}
                </select>
                <DialogDescription className="mt-1.5">
                  Authors write in this locale, and every target is translated from it.
                </DialogDescription>
                {/* The live region is mounted whether or not it has anything to say: a region that
                  only appears together with its text is not reliably announced, and an empty one
                  takes no space. */}
                <div role="status">
                  {droppedTarget !== null && (
                    <p className="text-muted-foreground mt-1.5 text-[12px]">
                      {droppedTarget} was removed from the target locales — a project cannot
                      translate its source locale into itself.
                    </p>
                  )}
                </div>
              </div>

              <div>
                <FieldLabel>Target locales</FieldLabel>
                {targets.length === 0 ? (
                  <p className="text-muted-foreground mb-2 text-[12px]">
                    No targets yet. A project with no targets still works, and Settings can add them
                    — but only while the project has no keys. The first import locks the list,
                    because every key then carries its own per-locale maps.
                  </p>
                ) : (
                  <ul className="mb-2 flex flex-wrap gap-1.5">
                    {targets.map((code) => (
                      <li
                        key={code}
                        className="border-border bg-card flex items-center gap-1.5 rounded-full border py-0.5 pr-1 pl-2.5 text-[11.5px]"
                      >
                        <span className="font-mono">{code}</span>
                        <span className="text-muted-foreground">
                          {findLocale(code)?.englishName ?? code}
                        </span>
                        {isRtlLocale(code) && (
                          <Pill tone="rtl" className="text-[10px]">
                            RTL
                          </Pill>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove ${findLocale(code)?.englishName ?? code}`}
                          className="text-placeholder hover:text-foreground px-1"
                          onClick={() => {
                            setTargets(targets.filter((entry) => entry !== code));
                          }}
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <LocaleSearch
                  label="Add a target locale"
                  placeholder="Search by name or code…"
                  exclude={[sourceLocale, ...targets]}
                  onPick={(locale) => {
                    setDroppedTarget(null);
                    setTargets([...targets, locale.code]);
                  }}
                />
              </div>

              {create.error !== null && (
                <p role="alert" className="text-destructive text-[12px]">
                  Could not create the project: {create.error.message}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              {/* Not a disclosure: see the note on `onSuccess`. One sentence pointing at the step
                that can show real values. */}
              <p className="text-muted-foreground flex-1 text-[11px] leading-snug">
                You will get a setup prompt carrying this project&rsquo;s real id once it exists.
              </p>
              <DialogClose asChild>
                <Button type="button" variant="outline" size="sm">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" size="sm" disabled={!canSubmit}>
                {create.isPending ? 'Creating…' : 'Create project'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * What a project looks like one second after it exists.
 *
 * Every value here is REAL — the id the mutation returned, and the name, source locale and targets
 * that were just written — so the setup prompt this step offers is one a developer can paste
 * without editing. That is the entire argument for the step existing.
 */
function CreatedStep({
  projectId,
  project,
  platform,
  onOpen,
}: {
  projectId: string;
  project: IntegrationProject;
  platform: ProjectPlatform;
  onOpen: () => void;
}) {
  const values = integrationValues(projectId, project);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{project.name} is ready</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <p className="text-muted-foreground text-[12px] leading-relaxed">
          Project id{' '}
          <code className="bg-muted rounded px-1 py-px font-mono text-[11px]">{projectId}</code>.
          Set the target locales before you import anything — the list locks once the project has
          keys.
        </p>
        <IntegrationPanel values={values} platform={platform} />
      </DialogBody>
      <DialogFooter>
        <div className="flex-1" />
        <Button type="button" size="sm" onClick={onOpen}>
          Go to project
        </Button>
      </DialogFooter>
    </>
  );
}
