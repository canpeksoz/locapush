/**
 * The five onboarding steps (Onboarding artboard, PDF p13-14) and how far a project is through
 * them. Shared by the wizard and the sidebar checklist so the two always agree.
 *
 * PROGRESS IS PARTLY DERIVED, PARTLY STORED. Four steps are facts about the project that the wizard
 * cannot fake: it exists (1), it has target languages (2), it has keys (3), it has published (5).
 * Only "Install SDK" (4) has no trace in the data, so it counts as done once the stored
 * `onboarding.step` has moved past it, or once the project has published (an app only publishes to
 * something that installed the SDK). A project that already did everything -- Cobalt -- shows no
 * checklist even though it never ran the wizard.
 */

import { NEVER_PUBLISHED_VERSION, type ProjectDoc } from '@locapush/shared';

export const ONBOARDING_STEPS = [
  { step: 1, label: 'Project', hint: 'Name and platform' },
  { step: 2, label: 'Languages', hint: 'Source and targets' },
  { step: 3, label: 'Strings', hint: 'Import or start empty' },
  { step: 4, label: 'Install SDK', hint: 'About 2 minutes' },
  { step: 5, label: 'First publish', hint: 'Go live' },
] as const;

export const LAST_STEP = ONBOARDING_STEPS.length;

type ProgressInput = Pick<ProjectDoc, 'locales' | 'keyCount' | 'publishedVersion' | 'onboarding'>;

/** Which of the five steps are done, in order. */
export function stepsDone(project: ProgressInput): boolean[] {
  const published = project.publishedVersion !== NEVER_PUBLISHED_VERSION;
  const stored = project.onboarding?.step ?? 1;
  return [
    true,
    project.locales.length > 0,
    project.keyCount > 0,
    published || stored > 4,
    published,
  ];
}

/** Whether the sidebar should still show the checklist. */
export function onboardingVisible(project: ProgressInput): boolean {
  if (project.onboarding?.done === true) return false;
  return stepsDone(project).some((done) => !done);
}

/** The step the wizard opens on: the stored one, else the first not done. Clamped to 1..5. */
export function startingStep(project: ProgressInput): number {
  const stored = project.onboarding?.step;
  if (stored !== undefined && Number.isFinite(stored)) {
    return Math.min(LAST_STEP, Math.max(1, Math.trunc(stored)));
  }
  const firstOpen = stepsDone(project).findIndex((done) => !done);
  return firstOpen === -1 ? LAST_STEP : firstOpen + 1;
}
