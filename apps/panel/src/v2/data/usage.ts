/**
 * Workspace usage for the Billing page (redesign M6 item 2): real numbers, plan limits as
 * placeholders.
 *
 * WHERE EACH NUMBER COMES FROM, measured against the repo on 2026-11-05:
 *
 * - Paid seats: the workspace's members whose role is owner, admin or developer. Translators and
 *   viewers are free (the Team and Billing artboards both say so).
 * - Keys: `keyCount` summed over the workspace's projects. `keyCount` is the denormalised counter
 *   every project document carries; the panel never counts key documents to show a total.
 * - Auto translation characters: `projects/{id}.mtUsage`, the counter map the translation worker
 *   increments (`functions/src/mt/usage.ts`, shape in `@locapush/shared` `mt-usage.ts`), summed over
 *   this UTC month's buckets. ONLY A PER-CHARACTER ENGINE RECORDS CHARACTERS: a Claude bucket
 *   counts tokens and stores `charactersSent: 0`. So Claude's work is not in the character figure;
 *   it is reported separately as `tokenBilledCells` so the page can say so instead of letting a
 *   Claude-only month read as "no translation happened".
 * - App requests (OTA bundle downloads): NOT MEASURED ANYWHERE. Apps fetch bundles straight from
 *   Storage/CDN; no function, counter or log sink in this repo records a download. Always `null`,
 *   which `UsageMeter` renders as "Not tracked yet".
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  MT_PROVIDER_BILLING,
  UNLIMITED_WORKSPACES,
  mtUsageMonth,
  parseMtUsageBucketKey,
  type WorkspaceRole,
} from '@locapush/shared';
import { db } from '@/lib/firebase';
import {
  fetchWorkspaceProjectUsage,
  type TeamMember,
  type WorkspaceProjectUsage,
} from '@/lib/team';

/** Roles that take a paid seat. */
export const PAID_ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'developer'];

/**
 * The plan this release shows. THERE IS NO PAYMENT PROVIDER AND NO PLAN RECORD: these are the Pro
 * column of the Billing artboard, rendered as placeholders exactly like `[PRICE]`. One constant so
 * the day plans are real, one line changes.
 */
export const PLACEHOLDER_PLAN = {
  name: 'Pro',
  price: '[PRICE]',
  seats: 10,
  keys: 2_000,
  autoTranslationCharacters: 500_000,
  appRequests: 5_000_000,
} as const;

/**
 * Workspaces that never pay and have no limits (ruling 2026-11-18): the operator's own
 * workspace, which holds the operator's apps. Every new company's terms are decided one by one.
 * The list is configuration: `UNLIMITED_WORKSPACES` in `packages/shared/src/deployment.ts`.
 */
export { UNLIMITED_WORKSPACES };

export function isUnlimitedWorkspace(ws: string): boolean {
  return UNLIMITED_WORKSPACES.includes(ws);
}

/**
 * What lies past a limit (ruling 2026-11-19): going over is BILLED AS EXTRA, never blocked
 * and never an error. Packages that cap usage come later. `null` when there is no limit or the
 * value is not measured; 0 when within the plan.
 */
export function overLimit(value: number | null, limit: number | null): number | null {
  if (value === null || limit === null) return null;
  return Math.max(0, value - limit);
}

export interface WorkspaceUsage {
  projectCount: number;
  keys: number;
  paidSeats: number;
  freeSeats: number;
  /** Characters sent to per-character engines this UTC month, across the workspace's projects. */
  autoTranslationCharacters: number;
  /** Cells translated this month by a token-billed engine (Claude), not in the character figure. */
  tokenBilledCells: number;
  /** Not measured anywhere; see the module note. */
  appRequests: null;
  /** First day of next month (UTC): when the monthly counters start again. */
  resetsOn: Date;
  /** Every language used by a workspace project, source first then targets, deduplicated. */
  locales: string[];
}

export function isPaidRole(role: WorkspaceRole): boolean {
  return PAID_ROLES.includes(role);
}

export function firstOfNextMonthUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** Pure, so the arithmetic is tested without Firestore. `now` is a parameter for the same reason. */
export function summariseWorkspaceUsage(
  projects: readonly WorkspaceProjectUsage[],
  members: readonly Pick<TeamMember, 'role'>[],
  now: Date,
): WorkspaceUsage {
  const month = mtUsageMonth(now);
  let keys = 0;
  let characters = 0;
  let tokenBilledCells = 0;
  const locales: string[] = [];
  for (const project of projects) {
    keys += project.keyCount;
    for (const code of [project.sourceLocale, ...project.locales]) {
      if (code !== '' && !locales.includes(code)) locales.push(code);
    }
    for (const [key, totals] of Object.entries(project.mtUsage ?? {})) {
      const bucket = parseMtUsageBucketKey(key);
      if (bucket === undefined || bucket.month !== month) continue;
      const billing = MT_PROVIDER_BILLING[bucket.provider];
      if (billing.kind === 'tokens') {
        tokenBilledCells += Number.isFinite(totals.cells) ? totals.cells : 0;
      } else {
        // `?? 0` past the type: buckets written before 2026-09-15 have no charactersSent field.
        const sent = (totals as { charactersSent?: number }).charactersSent ?? 0;
        characters += Number.isFinite(sent) ? sent : 0;
      }
    }
  }
  const paidSeats = members.filter((m) => isPaidRole(m.role)).length;
  return {
    projectCount: projects.length,
    keys,
    paidSeats,
    freeSeats: members.length - paidSeats,
    autoTranslationCharacters: characters,
    tokenBilledCells,
    appRequests: null,
    resetsOn: firstOfNextMonthUtc(now),
    locales,
  };
}

export const usageKeys = {
  projects: (ws: string) => ['v2', 'usage', 'projects', ws] as const,
};

/** The workspace's projects, as the meters and the Team page's language picker need them. */
export function useWorkspaceProjects(ws: string): UseQueryResult<WorkspaceProjectUsage[], Error> {
  return useQuery({
    queryKey: usageKeys.projects(ws),
    queryFn: () => fetchWorkspaceProjectUsage(db, ws),
    enabled: ws !== '',
  });
}
