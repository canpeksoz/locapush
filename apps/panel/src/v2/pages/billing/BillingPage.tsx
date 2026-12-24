/**
 * Billing & usage (`/w/:ws/billing`, Billing artboard, PDF p35–36; brief M6 item 2).
 *
 * THERE IS NO PAYMENT PROVIDER IN THIS RELEASE (brief 3.1 "Billing", 3.2 "real billing" out of
 * scope). So: prices are `[PRICE]` exactly as the artboard shows them, plan actions are disabled
 * with the reason next to them, and the invoice list is an empty state rather than the artboard's
 * three sample rows, because a row reading "Paid" for a payment that never happened would be a
 * record that is not true.
 *
 * THE METERS ARE REAL (see `v2/data/usage.ts` for each source): paid seats from the member list,
 * keys from each project's `keyCount`, auto translation characters from `mtUsage`, and app requests
 * `null` ("Not tracked yet") because nothing in this repo counts bundle downloads. Only the LIMITS
 * are placeholders, from {@link PLACEHOLDER_PLAN}.
 */

import { useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { Check, ReceiptText } from 'lucide-react';
import { Button, EmptyState, Pill, SkeletonGroup, Skeleton, UsageMeter } from '@/ui';
import { useTeamMembers } from '../../data/team';
import {
  PLACEHOLDER_PLAN,
  isUnlimitedWorkspace,
  overLimit,
  summariseWorkspaceUsage,
  useWorkspaceProjects,
} from '../../data/usage';
import { useTopbar } from '@/v2/shell/topbar-context';

const compact = (n: number) =>
  new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
    .format(n)
    .toLowerCase();

const PLANS = [
  {
    id: 'free',
    name: 'Free',
    price: '$0',
    period: 'forever',
    features: ['1 project', '500 keys', '2 paid seats', 'Community support'],
    action: 'Downgrade',
  },
  {
    id: 'pro',
    name: 'Pro',
    price: PLACEHOLDER_PLAN.price,
    period: 'per month',
    features: ['5 projects', '2,000 keys', '10 paid seats', '500k auto translation chars'],
    action: 'Current plan',
  },
  {
    id: 'team',
    name: 'Team',
    price: '[PRICE]',
    period: 'per month',
    features: ['Unlimited projects', '10,000 keys', 'Staging and production', 'Priority support'],
    action: 'Upgrade',
  },
] as const;

const NOT_YET = 'Plan changes aren’t available yet.';

/** Under a meter that went past its limit: extra usage is billed, never blocked (2026-11-19). */
function OverageNote({ over, format }: { over: number | null; format: (n: number) => string }) {
  if (over === null || over === 0) return null;
  return (
    <p className="text-warning-foreground text-[12px]" data-testid="overage-note">
      {`${format(over)} over the plan · billed as extra usage`}
    </p>
  );
}

export default function BillingPage() {
  const { ws = '' } = useParams();
  useTopbar({ title: 'Billing & usage' });

  const projects = useWorkspaceProjects(ws);
  const members = useTeamMembers(ws);
  const now = useMemo(() => new Date(), []);
  const usage =
    projects.data !== undefined && members.data !== undefined
      ? summariseWorkspaceUsage(projects.data, members.data, now)
      : null;
  const resets = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(usage?.resetsOn ?? now);
  const failed = projects.isError || members.isError;
  const unlimited = isUnlimitedWorkspace(ws);
  // An unlimited workspace has no limits to draw: values only, no bars, nothing "over".
  const limits = unlimited
    ? { seats: null, keys: null, autoTranslationCharacters: null, appRequests: null }
    : PLACEHOLDER_PLAN;
  const plain = (n: number) => new Intl.NumberFormat('en').format(n);

  return (
    <div className="flex max-w-[1100px] flex-col gap-6 p-6">
      <div className="flex flex-wrap items-stretch gap-6">
        <section
          aria-labelledby="current-plan-heading"
          className="border-border bg-card rounded-card flex min-w-0 flex-[1_1_320px] flex-col gap-3 border p-4"
        >
          <h2 id="current-plan-heading" className="text-muted-foreground text-[12px] font-normal">
            Current plan
          </h2>
          {unlimited ? (
            <>
              <p className="flex items-baseline gap-2">
                <span className="text-[22px] font-semibold">Unlimited</span>
                <span className="text-muted-foreground text-[13px]">No charge</span>
              </p>
              <p className="text-muted-foreground text-[13px]">
                This workspace has no limits and is never billed.
              </p>
            </>
          ) : (
            <>
              <p className="flex items-baseline gap-2">
                <span className="text-[22px] font-semibold">{PLACEHOLDER_PLAN.name}</span>
                <span className="text-muted-foreground text-[13px]">
                  {PLACEHOLDER_PLAN.price} / month
                </span>
              </p>
              <p className="text-muted-foreground text-[13px]">
                Not billed yet. Prices and limits are placeholders. Usage over a limit is billed as
                extra, never blocked.
              </p>
            </>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled aria-describedby="plan-actions-note">
              Upgrade to Team
            </Button>
            <Button disabled aria-describedby="plan-actions-note">
              Change plan
            </Button>
            <span id="plan-actions-note" className="text-muted-foreground text-[12px]">
              {NOT_YET}
            </span>
          </div>
        </section>

        <section
          aria-labelledby="usage-heading"
          className="border-border bg-card rounded-card min-w-0 flex-[1_1_480px] border p-4"
        >
          <h2 id="usage-heading" className="sr-only">
            Usage
          </h2>
          {failed ? (
            <p className="text-muted-foreground text-[13px]" role="status">
              Couldn&apos;t load usage. Check your connection and reload the page.
            </p>
          ) : usage === null ? (
            <SkeletonGroup label="Usage" className="grid gap-5 sm:grid-cols-2">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col gap-2">
                  <Skeleton className="w-24" />
                  <Skeleton className="h-1 w-full" />
                </div>
              ))}
            </SkeletonGroup>
          ) : (
            <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <UsageMeter label="Paid seats" value={usage.paidSeats} limit={limits.seats} />
                <OverageNote over={overLimit(usage.paidSeats, limits.seats)} format={plain} />
                <p className="text-muted-foreground text-[12px]">
                  Translators and viewers are free
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <UsageMeter label="Keys" value={usage.keys} limit={limits.keys} />
                <OverageNote over={overLimit(usage.keys, limits.keys)} format={plain} />
                <p className="text-muted-foreground text-[12px]">
                  {`Across ${String(usage.projectCount)} ${usage.projectCount === 1 ? 'project' : 'projects'}`}
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <UsageMeter
                  label="Auto translation"
                  value={usage.autoTranslationCharacters}
                  limit={limits.autoTranslationCharacters}
                  format={compact}
                />
                <OverageNote
                  over={overLimit(
                    usage.autoTranslationCharacters,
                    limits.autoTranslationCharacters,
                  )}
                  format={compact}
                />
                <p className="text-muted-foreground text-[12px]">
                  Characters this month · resets {resets}
                  {usage.tokenBilledCells > 0 &&
                    `. Claude bills by tokens, so its ${new Intl.NumberFormat('en').format(usage.tokenBilledCells)} ${usage.tokenBilledCells === 1 ? 'string' : 'strings'} aren’t counted here.`}
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <UsageMeter
                  label="App requests"
                  value={usage.appRequests}
                  limit={limits.appRequests}
                  format={compact}
                />
                <p className="text-muted-foreground text-[12px]">
                  Apps download strings directly, and those downloads aren&apos;t counted yet.
                </p>
              </div>
            </div>
          )}
        </section>
      </div>

      <section aria-labelledby="plans-heading" className="flex flex-col gap-3">
        <h2 id="plans-heading" className="text-[14px] font-semibold">
          Plans
        </h2>
        <ul className="grid gap-4 md:grid-cols-3">
          {PLANS.map((plan) => {
            const current = !unlimited && plan.id === 'pro';
            return (
              <li
                key={plan.id}
                className={`bg-card rounded-card flex flex-col gap-3 border p-4 ${current ? 'border-primary' : 'border-border'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[14px] font-semibold">{plan.name}</h3>
                  {current && <Pill tone="primary">Current</Pill>}
                </div>
                <p className="flex items-baseline gap-1.5">
                  <span className="text-[20px] font-semibold">{plan.price}</span>
                  <span className="text-muted-foreground text-[13px]">{plan.period}</span>
                </p>
                <ul className="flex flex-col gap-1.5 text-[13px]">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-center gap-2">
                      <Check aria-hidden="true" className="text-success size-4" strokeWidth={1.5} />
                      {feature}
                    </li>
                  ))}
                </ul>
                <Button className="mt-auto w-full" disabled aria-describedby="plan-actions-note">
                  {plan.action}
                </Button>
              </li>
            );
          })}
        </ul>
      </section>

      <section
        aria-labelledby="invoices-heading"
        className="border-border bg-card rounded-card overflow-hidden border"
      >
        <h2
          id="invoices-heading"
          className="border-border border-b px-4 py-3 text-[14px] font-semibold"
        >
          Invoices
        </h2>
        <EmptyState
          bare
          headingLevel={3}
          icon={ReceiptText}
          title="No invoices yet"
          description="Invoices appear here once billing is set up."
        />
      </section>
    </div>
  );
}
