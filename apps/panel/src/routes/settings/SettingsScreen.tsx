import { useMemo } from 'react';
import {
  MT_RATES_READ_ON,
  legacyMtProviderFault,
  resolveMtProviderChain,
  type ProjectDoc,
} from '@locapush/shared';
import { db, functions } from '@/lib/firebase';
import { cn } from '@/lib/utils';
import { useProject } from '@/project/project-context';
import {
  formatUsd,
  monthLabel,
  summariseMtUsage,
  type MtUsageSummary,
} from '@/routes/settings/mt-usage-summary';
import {
  distinctReasons,
  summariseMtChain,
  type MtChainKeyTypeVerdict,
} from '@/routes/settings/mt-chain-summary';
import {
  chainReadiness,
  describeEngine,
  type MtChainReadiness,
} from '@/routes/settings/mt-readiness';
import { useAutoRetranslateToggle } from '@/routes/settings/project-settings';
import { Card, CardCopy, CardTitle } from '@/routes/settings/card';
import { count, localeName } from '@/routes/settings/format';
import { TargetLocalesCard } from '@/routes/settings/TargetLocalesCard';
import { sdkSnippetLines, snippetText } from '@/routes/settings/sdk-snippet';
import { CopyButton } from '@/components/ui/copy-button';
import { ConnectionTest } from '@/routes/settings/ConnectionTest';
import { IntegrationPanel } from '@/integration/IntegrationPanel';
import { integrationValues } from '@/integration/values';

/**
 * The Settings tab: artboard `1f`, plus the machine-translation total the
 * product owner asked for.
 *
 * WHAT IS LIVE HERE AND WHAT IS NOT, because from a screenshot they look the
 * same. Two things write: the `Copy` button, and the automatic-re-translation
 * switch. Everything else — changing the source locale, adding or removing a
 * target locale, deleting the project — is a pass over the whole `keys`
 * collection or over Storage, is not something a browser can do atomically, and
 * has no callable deployed. Those are rendered disabled with a `title` naming
 * the missing piece, rather than wired to a client-side approximation that would
 * half-apply and leave the project inconsistent. See
 * `routes/settings/project-settings.ts` for the argument in full.
 */
export function SettingsScreen() {
  const { projectId, project } = useProject();
  const autoRetranslate = useAutoRetranslateToggle(db, { projectId });

  const targets = project.locales;

  /**
   * The month is read once per render rather than per card, and it is UTC —
   * `mtUsageMonth` says why: a month boundary in local time is a different
   * month, and the worker keys its buckets in UTC.
   */
  const usage = useMemo(() => summariseMtUsage(project.mtUsage, new Date()), [project.mtUsage]);

  /**
   * The chain, and what it can do with each key type.
   *
   * Both resolved with the functions the WORKER uses — `resolveMtProviderChain`
   * for the order and the sanitising, `chainKeyTypeCapability` underneath
   * `summariseMtChain` for the verdicts — so this card describes the engines
   * that will really be asked rather than a second reading of the same document.
   */
  const chain = useMemo(
    () => resolveMtProviderChain({ projectChain: project.mtProviderChain }),
    [project.mtProviderChain],
  );
  const chainVerdicts = useMemo(
    () => summariseMtChain({ chain, sourceLocale: project.sourceLocale, locales: project.locales }),
    [chain, project.locales, project.sourceLocale],
  );
  /**
   * The other half of the same question, and the half the card used to be silent about: not what
   * these engines could produce, but which of them this deploy can call at all.
   */
  const readiness = useMemo(() => chainReadiness(chain), [chain]);
  // The panel half of "fail loudly" for the deleted single-engine field. The
  // worker refuses the whole project; this is where a person can read why.
  const legacyFault = legacyMtProviderFault(project) ?? null;

  const keysNote = `all ${count(project.keyCount)} ${project.keyCount === 1 ? 'key' : 'keys'}`;
  const sourceLocaleBlocked = `Changing the source locale needs a Cloud Function, and none is deployed. It has to mark ${keysNote} outdated in every one of the ${count(targets.length)} target locales AND enqueue a re-run for all of them in one pass (design-conflict-report C8). A browser cannot do that without leaving the project half-changed.`;
  const deleteBlocked = `Deleting a project needs a Cloud Function, and none is deployed. A browser can delete the project document and nothing else: ${keysNote}, their history, the releases and the published bundles in Storage would all be left behind, and the bundles are what shipped apps are still downloading.`;

  return (
    <section className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[760px] flex-col gap-7 px-6 pt-9 pb-12">
        <div>
          <h1 className="mb-4 text-[17px] font-semibold">Project settings</h1>

          <Card>
            <CardTitle>Source locale</CardTitle>
            <CardCopy>
              All keys are authored in this locale. Changing it re-runs machine translation for
              every target.
            </CardCopy>
            <button
              type="button"
              disabled
              title={sourceLocaleBlocked}
              className="border-input bg-muted inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-[12.5px] disabled:opacity-60"
            >
              <span className="font-mono text-[11px] font-medium text-[#3e3e45]">
                {project.sourceLocale}
              </span>
              {localeName(project.sourceLocale)}
              <span aria-hidden="true" className="text-placeholder text-[10px]">
                ▾
              </span>
            </button>
          </Card>
        </div>

        <TargetLocalesCard
          projectId={projectId}
          sourceLocale={project.sourceLocale}
          locales={targets}
          keyCount={project.keyCount}
        />

        <MachineTranslationCard
          usage={usage}
          chain={chain.join(' → ')}
          verdicts={chainVerdicts}
          readiness={readiness}
          targetCount={project.locales.filter((locale) => locale !== project.sourceLocale).length}
          legacyFault={legacyFault}
          autoRetranslateOutdated={project.autoRetranslateOutdated}
          pending={autoRetranslate.isPending}
          error={autoRetranslate.error}
          onToggle={(enabled) => {
            autoRetranslate.mutate(enabled);
          }}
        />

        <IntegrationCard projectId={projectId} project={project} />

        <div className="bg-card rounded-lg border border-[#efd3d1] p-[18px]">
          <div className="text-destructive mb-1 text-[13px] font-semibold">Danger zone</div>
          <div className="flex items-center justify-between gap-4">
            {/* The design's sentence, with this project's real key count. The last
                clause is the true one and the reason it is worth saying: bundles
                are world-readable objects in Storage and an app that already
                downloaded one keeps working. */}
            <span className="text-muted-foreground text-[12px]">
              Deletes the project, {keysNote} and release history. Apps keep their last downloaded
              release.
            </span>
            <button
              type="button"
              disabled
              title={deleteBlocked}
              className="text-destructive border-destructive-border rounded-md border bg-white px-3.5 py-1.5 text-[12.5px] font-semibold whitespace-nowrap disabled:opacity-60"
            >
              Delete project
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * What machine translation has cost this month, and the switch that decides
 * whether an ordinary edit adds to it.
 *
 * THE FIGURE IS AN ESTIMATE AND HAS TO READ AS ONE. Only the token counts were
 * measured — the worker records what the API said it charged. The dollars are
 * computed on read, from a rate table with a date on it (`MT_RATES_READ_ON`) and
 * a batch multiplier applied, so they are as old as that date and as right as
 * that assumption. That is why the tokens are the large number and the dollars
 * are the small one, and why the caveat is printed rather than hidden in a
 * tooltip: the wrong reading of this card is "the bill is $4.62", and nothing
 * about a big dollar figure would discourage it.
 */
function MachineTranslationCard({
  usage,
  chain,
  verdicts,
  readiness,
  targetCount,
  legacyFault,
  autoRetranslateOutdated,
  pending,
  error,
  onToggle,
}: {
  usage: MtUsageSummary;
  /** The engines in order, already joined — `google → deepl → claude`. */
  chain: string;
  verdicts: readonly MtChainKeyTypeVerdict[];
  readiness: MtChainReadiness;
  targetCount: number;
  /** Why machine translation is refused for this project entirely, or `null`. */
  legacyFault: string | null;
  autoRetranslateOutdated: boolean;
  pending: boolean;
  error: Error | null;
  onToggle: (enabled: boolean) => void;
}) {
  return (
    <Card>
      <CardTitle>Auto translation</CardTitle>
      <CardCopy>
        Which engines this project uses, what they can and cannot translate, and what it has spent.
      </CardCopy>

      {legacyFault === null ? null : (
        <p
          role="alert"
          className="text-destructive bg-destructive-tint mb-3 rounded-md px-3 py-2 text-[12px] leading-relaxed"
        >
          Auto translation is switched off for this project: {legacyFault}
        </p>
      )}

      <MtChainFigure
        chain={chain}
        verdicts={verdicts}
        readiness={readiness}
        targetCount={targetCount}
      />

      <div className="border-border-hairline mt-4 border-t pt-3.5">
        <MtUsageFigure usage={usage} />
      </div>

      <label className="border-border-hairline mt-4 flex items-start gap-2.5 border-t pt-3.5">
        <input
          type="checkbox"
          checked={autoRetranslateOutdated}
          disabled={pending}
          onChange={(event) => {
            onToggle(event.target.checked);
          }}
          className="mt-0.5"
        />
        <span>
          <span className="block text-[12.5px] font-medium">
            Re-translate outdated strings automatically
          </span>
          {/* The default is OFF, and the reason is the point of the sentence:
              editing one source string outdates its translation in every target,
              so an automatic re-run turns a typo fix into 55 paid requests. */}
          <span className="text-muted-foreground mt-0.5 block text-[12px]">
            Editing a source string marks its translations outdated. With this on, they are also
            queued for a fresh machine translation, which costs tokens. Off by default so an edit
            never silently spends.
          </span>
        </span>
      </label>

      {error === null ? null : (
        <p className="text-destructive mt-2 text-[11.5px]" role="alert">
          That setting did not save: {error.message}
        </p>
      )}
    </Card>
  );
}

/**
 * What the configured chain can and cannot handle, per key type.
 *
 * WHAT IT CLAIMS: for each key type, which target locales the chain's engines
 * are able to produce at all. That is arithmetic over CLDR plural categories —
 * English carries `one, other`, Arabic needs six, and a text translation API
 * returns one string for one string — so it is true regardless of credentials,
 * quotas or network, and it is the claim the product owner asked to be stated
 * plainly instead of discovered from a queue that never drains.
 *
 * WHAT IT DELIBERATELY DOES NOT CLAIM, said on screen rather than only here:
 * that an engine is configured, and that it carries a given locale. A
 * provider's locale catalogue is fetched from the engine and cached at run time
 * (`functions/src/mt/providers/catalog.ts`), and its credential lives in Cloud
 * Secret Manager; a browser can read neither, and a card that implied it had
 * checked them would be worse than one that said nothing. So "can handle" here
 * means "nothing about the key type stops it", and what the worker ACTUALLY
 * could not route is on the Keys screen, behind the `Unroutable` filter, where
 * it is measured rather than predicted.
 */
/**
 * Two statements, in this order and visibly separated: what this deploy can call, then what the
 * chain could do if it could call everything.
 *
 * THE ORDER IS THE FIX. Until 2026-09-14 only the second was printed, in the present tense — "this
 * chain can produce them in all 1 target locale" — on a deployment where `SECRETS_WITH_A_VERSION`
 * was empty and nothing could be translated at all. A capability is not a readiness, and a card
 * that leads with the capability teaches the reader to read it as one.
 */
function MtChainFigure({
  chain,
  verdicts,
  readiness,
  targetCount,
}: {
  chain: string;
  verdicts: readonly MtChainKeyTypeVerdict[];
  readiness: MtChainReadiness;
  targetCount: number;
}) {
  return (
    <div>
      <p className="text-[12.5px]">
        Engines, in order: <span className="font-mono text-[11.5px] font-medium">{chain}</span>
      </p>
      <p className="text-muted-foreground mt-0.5 text-[11.5px]">
        The first engine that is configured, carries the locale and can produce the key type takes
        the cell; the rest are never called.
      </p>

      <div className="border-border-hairline mt-3.5 border-t pt-3">
        <h4 className="text-subtle-foreground mb-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase">
          Credentials in this deploy
        </h4>
        {readiness.noneConfigured ? (
          <p className="text-destructive text-[12px] leading-relaxed">
            {readiness.anyUnknown
              ? 'No engine in this list is known to be callable, so nothing may be translatable today.'
              : 'No engine in this list has a credential, so nothing can be translated today.'}
          </p>
        ) : null}
        <ul className="mt-1 flex flex-col gap-1">
          {readiness.engines.map((engine) => (
            <li
              key={engine.provider}
              className={cn(
                'text-[11.5px] leading-relaxed',
                engine.state === 'missing-secret' ? 'text-destructive' : 'text-muted-foreground',
              )}
            >
              {describeEngine(engine)}
            </li>
          ))}
        </ul>
        {readiness.pluralBlockedBy.length === 0 ? null : (
          /*
            Named, because it is the specific thing somebody is about to plan around. The key-type
            table below will still say the chain CAN produce plurals, and it is right: the engine
            that can is simply not callable in this deploy.
          */
          <p className="text-destructive mt-1.5 text-[11.5px] leading-relaxed">
            Plural keys therefore stay in the source language in every target locale:{' '}
            {readiness.pluralBlockedBy.map((engine) => engine.provider).join(', ')}{' '}
            {readiness.pluralBlockedBy.length === 1 ? 'is' : 'are'} the only engine
            {readiness.pluralBlockedBy.length === 1 ? '' : 's'} in this list that can produce plural
            forms at all, and{' '}
            {readiness.pluralBlockedBy
              .map((engine) => engine.secret ?? 'its credential')
              .join(', ')}{' '}
            {readiness.pluralBlockedBy.length === 1 ? 'is' : 'are'} not set. Setting{' '}
            {readiness.pluralBlockedBy.length === 1 ? 'it' : 'them'} and redeploying resolves it.
          </p>
        )}
      </div>

      <h4 className="text-subtle-foreground mt-3.5 mb-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase">
        What the engines could produce, credentials aside
      </h4>
      <ul className="flex flex-col gap-1.5">
        {verdicts.map((verdict) => (
          <li key={verdict.type} className="text-[12px] leading-relaxed">
            <span className="font-semibold">
              {verdict.type === 'text' ? 'Text keys' : 'Plural keys'}:
            </span>{' '}
            {verdict.refused.length === 0 ? (
              <span>
                nothing about the key type stops these engines producing them in any of the{' '}
                {count(targetCount)} {targetCount === 1 ? 'target locale' : 'target locales'}.
              </span>
            ) : (
              <span className="text-destructive">
                {verdict.servable.length === 0
                  ? `no engine in this list can produce them in any of the ${count(targetCount)} target ${targetCount === 1 ? 'locale' : 'locales'}`
                  : `${count(verdict.refused.length)} of ${count(targetCount)} target locales cannot be produced by these engines (${verdict.refused.map((refusal) => refusal.locale).join(', ')})`}
                . {distinctReasons(verdict).join(' ')}
              </span>
            )}
          </li>
        ))}
      </ul>

      {/* THE HONEST LIMIT, printed rather than assumed. Two of routing's three
          questions are answered by the engine itself at run time, and this card
          has asked neither. Leaving that out would turn a true statement about
          plurals into a false statement about everything. */}
      <p className="text-muted-foreground mt-2 text-[11.5px] leading-relaxed">
        The two lists above answer different questions and neither answers the other's. This one is
        arithmetic over plural categories: it is true whatever is deployed. Whether an engine
        carries a particular LOCALE is a third question, read from the engine when translation runs
        and answered by neither — so a key type listed here can still end up needing attention in a
        locale no engine carries. What actually could not be translated is on the Keys screen, under
        the Needs attention filter.
      </p>
    </div>
  );
}

/** The three things `mtUsage` can say, each said differently. */
function MtUsageFigure({ usage }: { usage: MtUsageSummary }) {
  if (usage.kind === 'never') {
    // NOT "$0.00". The counters are written by the worker as results land, so a
    // project with no `mtUsage` field has never had one land — which is a
    // different fact from having spent nothing, and the only honest thing to
    // print is the fact itself.
    return (
      <p className="text-muted-foreground text-[12.5px]">
        Nothing has been machine-translated in this project yet, so there is no token count to show.
        That is not the same as zero — these totals only exist once a translation has landed.
      </p>
    );
  }

  if (usage.kind === 'other-months') {
    return (
      <p className="text-muted-foreground text-[12.5px]">
        Nothing machine-translated in {monthLabel(usage.month)}. The most recent month with any
        spend is {monthLabel(usage.latestMonth)}.
      </p>
    );
  }

  /*
   * WHICH UNIT LEADS. A month spent entirely on Google has no tokens in it, and a headline reading
   * "~0 tokens, ~$0.73 this month" describes money arriving from nowhere. The engines in the chain
   * bill in two different units, so the headline names the one this month was actually spent in,
   * and shows both when both moved.
   */
  const charactersSent = usage.characters.reduce((sum, entry) => sum + entry.charactersSent, 0);
  const units: string[] = [];
  if (usage.tokens > 0 || charactersSent === 0) units.push(`~${count(usage.tokens)} tokens`);
  if (charactersSent > 0) units.push(`~${count(charactersSent)} characters`);

  return (
    <div>
      {/* The measured quantity first, larger and in the mono face every number on this panel
          uses; dollars second and quieter. The `~` on both is not decoration —
          the token total is a sum of per-response counts and the dollars are a
          rate away from being a guess. */}
      <p className="font-mono text-[19px] font-semibold">
        {units.join(' · ')}
        <span className="text-muted-foreground text-[14px] font-normal">
          , ~{formatUsd(usage.costUsd)} this month
        </span>
      </p>
      <p className="text-faint mt-1 text-[11.5px]">
        {monthLabel(usage.month)} · {count(usage.cells)} {usage.cells === 1 ? 'cell' : 'cells'}{' '}
        translated · {usage.models.join(', ')}
      </p>
      <p className="text-muted-foreground mt-2 text-[11.5px] leading-relaxed">
        The tokens are measured. The dollar figure is an estimate: it is computed on read from rates
        read on {MT_RATES_READ_ON}, at the Message Batches price, and it is not a bill.
      </p>
      {usage.characters.length === 0 ? null : (
        <div className="mt-2 space-y-1">
          {usage.characters.map((entry) => (
            <p key={entry.provider} className="text-muted-foreground text-[11.5px] leading-relaxed">
              {entry.provider}: {count(entry.charactersSent)} characters sent ·{' '}
              {count(entry.freeCharactersRemaining)} of {count(entry.freeCharactersPerMonth)} free
              remain.
            </p>
          ))}
          {/* WHOSE COUNT IT IS. Written here for the same reason it is written in the translate
              dialog: this is what the worker counted as it made each call, and it drifts from the
              vendor's ledger by construction — work done outside this project never reaches the
              counter, vendors round their own way, and their month rolls over in their timezone. */}
          <p className="text-faint text-[11.5px] leading-relaxed">
            Characters SENT, including calls whose results were rejected — the provider billed those
            too. It is our record, not the provider&rsquo;s; the billing console is the authority.
          </p>
        </div>
      )}
      {usage.unpricedModels.length === 0 ? null : (
        <p className="text-destructive mt-1 text-[11.5px]">
          The dollar figure leaves out {usage.unpricedModels.join(', ')}: this build has no rate for{' '}
          {usage.unpricedModels.length === 1 ? 'it' : 'them'}. Those tokens are included in the
          count above, so the real cost is higher than the figure.
        </p>
      )}
    </div>
  );
}

/**
 * Integration, in the card that used to hold only a code snippet.
 *
 * WHAT CHANGED AND WHY, 2026-09-14. The card was a `pubspec.yaml` fragment and a `Locapush.init` call.
 * Everything else an integrator needs — how the bundle is fetched, what happens offline, what to do
 * on a platform with no SDK, how to tell whether the app is even on an over-the-air bundle — lived
 * nowhere, or in a hand-written prompt that had already drifted from the package once. It is now
 * one content tree in `src/integration/`, rendered here, on the Integration tab, and as a prompt
 * for a coding agent: three renderings, no second copy.
 *
 * The snippet stays, still built from `sdkSnippetLines` and still copied character-for-character
 * from the array it is drawn from, because it is what somebody pastes in the first thirty seconds.
 * The disclosures are for the next hour.
 */
function IntegrationCard({ projectId, project }: { projectId: string; project: ProjectDoc }) {
  const lines = useMemo(
    () => sdkSnippetLines({ projectId, sourceLocale: project.sourceLocale }),
    [projectId, project.sourceLocale],
  );
  const values = useMemo(() => integrationValues(projectId, project), [projectId, project]);

  return (
    <Card>
      <div className="mb-1 flex items-start justify-between gap-3">
        <CardTitle>Integration</CardTitle>
        <CopyButton label="Copy" text={() => snippetText(lines)} />
      </div>
      <CardCopy>
        Add the SDK to your app. Published releases are fetched over the air at launch.
      </CardCopy>
      <pre className="bg-code-surface text-code-foreground mb-3.5 overflow-auto rounded-lg px-4 py-3.5 font-mono text-[12px] leading-[1.7]">
        {/* One element per line, holding its spans and NOTHING else — no padding
            character on a blank line. That is what lets a test rebuild the
            rendered text by joining the children with newlines and compare it to
            what `Copy` put on the clipboard; a blank line padded with a space (or
            worse, a non-breaking space) would make the two differ by a character
            nobody can see. An empty line keeps its height from the class. */}
        {lines.map((line, index) => (
          // Lines have no id of their own and the snippet is a fixed list built
          // from one call, so the index IS the identity here.
          <div key={index} className="min-h-[1.7em]">
            {line.map((span, spanIndex) => (
              <span
                key={spanIndex}
                className={cn(
                  span.tone === 'comment' && 'text-code-comment',
                  span.tone === 'string' && 'text-code-string',
                )}
              >
                {span.text}
              </span>
            ))}
          </div>
        ))}
      </pre>

      <IntegrationPanel values={values} platform={project.platform} />

      <ConnectionTest functions={functions} projectId={projectId} />
    </Card>
  );
}
