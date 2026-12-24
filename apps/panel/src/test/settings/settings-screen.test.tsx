/**
 * The Settings tab, against artboard `1f` and against what the screen is
 * ALLOWED to do.
 *
 * Half of these assertions are about things being disabled, and that is the
 * point rather than a shortfall: changing a source locale, adding a target
 * locale and deleting a project are each a pass over the whole `keys`
 * collection, none has a callable deployed, and a screen that offered them
 * anyway would half-apply them from a browser. So the test pins BOTH that they
 * do nothing and that they say what they are waiting for — a disabled control
 * with no explanation is indistinguishable from a bug.
 */

import { render, screen, waitFor, type RenderResult } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLES_BUCKET,
  DEFAULT_BUNDLE_BASE_URL,
  LOCALES,
  SDK_GIT_REF,
  SDK_GIT_URL,
  SDK_PACKAGE_PATH,
  type MtUsageByBucket,
  type ProjectDoc,
} from '@locapush/shared';
import { ProjectContext, type ProjectValue } from '@/project/project-context';
import { SettingsScreen } from '@/routes/settings/SettingsScreen';

const mocks = vi.hoisted(() => ({
  doc: vi.fn(),
  updateDoc: vi.fn(),
  serverTimestamp: vi.fn(),
  runTransaction: vi.fn(),
  /** What the faked transaction reports for `keyCount`; a test sets it per project. */
  transactionKeyCount: { value: 0 },
  /** Every `transaction.update(ref, data)` of the last run. */
  transactionUpdates: [] as { path: unknown; data: Record<string, unknown> }[],
  /*
   * The Firebase app object is still mocked because `@/lib/firebase` exports it, but the snippet no
   * longer reads `options.storageBucket`: the bundle URL is a shared constant now, not a build-time
   * env var. This mock pinning the DEFAULT bucket is what made the wrong URL look correct in CI.
   */
  app: { options: {} },
  /** The callable the locale editor reaches on a project WITH keys. */
  setLocalesCall: vi.fn(),
  httpsCallable: vi.fn(),
}));

vi.mock('@/lib/firebase', () => ({
  app: mocks.app,
  auth: {},
  db: {},
  storage: {},
  functions: {},
  FUNCTIONS_REGION: 'europe-west1',
}));
vi.mock('firebase/functions', () => ({ httpsCallable: mocks.httpsCallable }));
vi.mock('firebase/firestore', () => ({
  doc: mocks.doc,
  updateDoc: mocks.updateDoc,
  serverTimestamp: mocks.serverTimestamp,
  runTransaction: mocks.runTransaction,
}));

const ZERO_TIME = { seconds: 0, nanoseconds: 0 };

/**
 * The design's project: 55 targets of which exactly 4 are RTL, so the card's
 * `55 locales · 4 RTL` header and its `+ 41 more` overflow are asserted against
 * numbers this fixture actually holds rather than against a count the screen
 * computed for itself.
 */
const RTL_TARGETS = ['ar', 'he', 'fa', 'ur'];
const LTR_TARGETS = LOCALES.filter((info) => !info.rtl && info.code !== 'en')
  .slice(0, 51)
  .map((info) => info.code);
const DESIGN_LOCALES = [...LTR_TARGETS, ...RTL_TARGETS];

function projectFixture(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    name: 'Loop — Habit Tracker',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: DESIGN_LOCALES,
    rtlLocales: RTL_TARGETS,
    memberUids: ['editor-uid'],
    keyCount: 1284,
    publishedVersion: 14,
    draftDirty: true,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: ZERO_TIME,
    updatedAt: ZERO_TIME,
    ...overrides,
  };
}

function renderSettings(project: ProjectDoc = projectFixture()): RenderResult {
  const value: ProjectValue = {
    projectId: 'prj_8f2k1',
    project,
    visibleLocales: [],
    setVisibleLocales: () => {},
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ProjectContext.Provider value={value}>
        <SettingsScreen />
      </ProjectContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.doc.mockReset();
  mocks.updateDoc.mockReset();
  mocks.serverTimestamp.mockReset();
  mocks.runTransaction.mockReset();
  mocks.transactionUpdates.length = 0;
  mocks.transactionKeyCount.value = 0;
  mocks.doc.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.serverTimestamp.mockImplementation(() => '<serverTimestamp>');
  mocks.updateDoc.mockResolvedValue(undefined);
  /*
   * A transaction that reads what the fixture says and records what was written.
   *
   * `keyCount` comes from `mocks.transactionKeyCount` rather than from the rendered project on
   * purpose: the guard exists for the case where the two DISAGREE — an import landing between the
   * render and the press — and a fake that read the rendered project could never express it.
   */
  mocks.runTransaction.mockImplementation(
    async (
      _db: unknown,
      body: (transaction: {
        get: (ref: unknown) => Promise<{ exists: () => boolean; get: (field: string) => unknown }>;
        update: (ref: unknown, data: Record<string, unknown>) => void;
      }) => Promise<void>,
    ) => {
      await body({
        get: () =>
          Promise.resolve({
            exists: () => true,
            get: (field: string) =>
              field === 'keyCount' ? mocks.transactionKeyCount.value : undefined,
          }),
        update: (ref, data) => {
          mocks.transactionUpdates.push({ path: (ref as { path?: unknown }).path, data });
        },
      });
    },
  );
});

describe('the four cards of 1f', () => {
  it('carries the design’s copy, word for word', () => {
    renderSettings();

    expect(
      screen.getByText(
        'All keys are authored in this locale. Changing it re-runs machine translation for every target.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('New source strings are machine-translated to every locale here.'),
    ).toBeInTheDocument();
    // "your app", not "your Flutter app": the card now carries the wire contract for the three
    // platforms that have no SDK as well, and the sentence would be false for them.
    expect(
      screen.getByText(
        'Add the SDK to your app. Published releases are fetched over the air at launch.',
      ),
    ).toBeInTheDocument();
    // The danger-zone sentence, with this project's real key count substituted
    // for the artboard's literal 1,284.
    expect(
      screen.getByText(
        'Deletes the project, all 1,284 keys and release history. Apps keep their last downloaded release.',
      ),
    ).toBeInTheDocument();
  });

  it('heads the locale card with the counts and hides the rest behind an overflow', () => {
    renderSettings();

    expect(screen.getByText('55 locales · 4 RTL')).toBeInTheDocument();
    // Fourteen chips and `+ 41 more`, exactly as `1f` draws it.
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(14);
    expect(screen.getByText('+ 41 more')).toBeInTheDocument();
  });

  /**
   * The RTL badge is drawn from the locale registry, which is where every other
   * surface in the panel gets direction from. This fixture puts its four RTL
   * targets last, so they fall past the 14 chips shown — which makes the honest
   * check that a chip in view gets the badge only when the registry says so.
   */
  it('badges a right-to-left chip and leaves the others alone', () => {
    renderSettings(projectFixture({ locales: ['ar', 'tr', 'he', 'de'] }));

    expect(screen.getByText('4 locales · 2 RTL')).toBeInTheDocument();
    // Two badges for four chips: the count and the badges come from the same
    // registry call, so a chip carrying one is a chip the registry called RTL.
    expect(screen.getAllByText('RTL')).toHaveLength(2);
    expect(screen.getByText('Turkish')).toBeInTheDocument();
  });
});

describe('the integration card', () => {
  it('renders the platform selector, the prompt button and the closed disclosures', () => {
    renderSettings();

    // The snippet is still the first thing, because it is what somebody pastes in the first
    // thirty seconds.
    expect(screen.getByText('# pubspec.yaml')).toBeInTheDocument();

    // And the rest of the integration content is below it, from the same tree the Integration tab
    // and the prompt read.
    expect(screen.getByRole('button', { name: /^Flutter/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Copy setup prompt' })).toBeInTheDocument();

    // Closed by default: a section's body is not in the tree until it is opened.
    expect(screen.getByText('Add the dependency')).toBeInTheDocument();
    expect(screen.queryByText(/Pin the tag, never a branch/)).toBeNull();
  });

  it('marks the platforms that have no SDK, on the choice itself', () => {
    // A reader deciding which tab to open is exactly who needs to know there is no SDK behind it.
    renderSettings();
    expect(screen.getByRole('button', { name: /^Android/ })).toHaveTextContent('no SDK');
    expect(screen.getByRole('button', { name: /^iOS/ })).not.toHaveTextContent('no SDK');
    expect(screen.getByRole('button', { name: /^Flutter/ })).not.toHaveTextContent('no SDK');
  });

  it('opens a section, and what appears is the content tree’s own words', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings();

    await user.click(screen.getByText('Add the dependency'));

    // The section OPENS with what to run, rather than a warning a reader can only agree with.
    expect((await screen.findAllByText(/flutter pub get/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Pin the tag, never a branch/)).toBeInTheDocument();
    // The verification line, which is the reader's answer to "how do you know".
    expect(screen.getByText(/packages\/shared\/test\/sdk-pin.test.ts/)).toBeInTheDocument();
  });
});

describe('what Settings may not do yet', () => {
  /**
   * Each of these must be inert AND must explain itself. The `title` naming the
   * missing Cloud Function is the difference between "not built yet" and "broken",
   * and it is the only thing on screen that says which.
   */
  it('cannot change the source locale, and says what that would take', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings();

    const control = screen.getByRole('button', { name: /en\s*English/ });
    expect(control).toBeDisabled();
    expect(control.getAttribute('title')).toMatch(/needs a Cloud Function, and none is deployed/);
    expect(control.getAttribute('title')).toMatch(/mark all 1,284 keys outdated/);

    await user.click(control).catch(() => undefined);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  const EMPTY = projectFixture({ keyCount: 0, locales: ['tr', 'de'], rtlLocales: [] });

  it('sends a project WITH keys to the server, because a browser cannot backfill them', async () => {
    /*
     * WHAT THIS REPLACED, and why the change is not a loosening. This card used to be disabled
     * above `keyCount: 0` with a message ending "(setProjectLocales, backlog)". The backlog item
     * became a blocker on 2026-09-15 — the registry started recognising es-MX, pt-PT and fr-CA
     * while the one project that wants them carried 428 keys — so the Cloud Function was written,
     * and the guard it stood in for now IS the thing doing the work.
     *
     * The assertion is that the browser does NOT write the project document directly: the whole
     * hazard was a locale added to the list alone, which is never machine-translated and reports
     * 100% coverage while shipping nothing.
     */
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mocks.httpsCallable.mockImplementation((_functions: unknown, name: string) => {
      expect(name).toBe('setProjectLocales');
      return mocks.setLocalesCall;
    });
    mocks.setLocalesCall.mockResolvedValue({
      data: {
        locales: ['tr', 'pl'],
        added: ['pl'],
        removed: [],
        keysTouched: 1_284,
        keysMarkedDirty: 0,
      },
    });
    // An explicit small list: the design fixture already targets the first 51 LTR locales, so `pl`
    // would parse as "already targeted" and nothing would be sent.
    renderSettings(projectFixture({ keyCount: 1_284, locales: ['tr'], rtlLocales: [] }));

    await user.type(screen.getByLabelText('Paste locale codes'), 'pl');
    await user.click(screen.getByRole('button', { name: 'Add 1 locale' }));

    await waitFor(() => {
      expect(mocks.setLocalesCall).toHaveBeenCalled();
    });
    const sent = mocks.setLocalesCall.mock.calls[0]?.[0] as { locales: string[] };
    // The COMPLETE list, not a delta — the callable replaces rather than appends.
    expect(sent.locales).toEqual(['tr', 'pl']);

    // And nothing went straight to Firestore.
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.runTransaction).not.toHaveBeenCalled();
  });

  it('reports what the pass changed, in the numbers the server measured', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mocks.httpsCallable.mockReturnValue(mocks.setLocalesCall);
    mocks.setLocalesCall.mockResolvedValue({
      data: {
        locales: ['tr', 'pl'],
        added: ['pl'],
        removed: [],
        keysTouched: 1_284,
        keysMarkedDirty: 0,
      },
    });
    // An explicit small list: the design fixture already targets the first 51 LTR locales, so `pl`
    // would parse as "already targeted" and nothing would be sent.
    renderSettings(projectFixture({ keyCount: 1_284, locales: ['tr'], rtlLocales: [] }));

    await user.type(screen.getByLabelText('Paste locale codes'), 'pl');
    await user.click(screen.getByRole('button', { name: 'Add 1 locale' }));

    // A pass over every key deserves a sentence with numbers in it rather than silence.
    expect(await screen.findByText(/Added pl across 1,284 keys/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing new to publish/)).toBeInTheDocument();
  });

  it('says which path the press will take, before it is pressed', () => {
    renderSettings();
    expect(
      screen.getByText(/rewrites every one of this project.s all 1,284 keys/),
    ).toBeInTheDocument();
    expect(screen.getByText(/it can take a minute/)).toBeInTheDocument();
    // NOT translated by this. An edit must never silently spend money.
    expect(screen.getByText(/press Translate for that/)).toBeInTheDocument();
  });

  it('removes a locale through a transaction that writes the derived RTL list too', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings(projectFixture({ keyCount: 0, locales: ['tr', 'ar'], rtlLocales: ['ar'] }));

    const remove = screen.getByRole('button', { name: 'Remove ar' });
    expect(remove).toBeEnabled();
    await user.click(remove);

    await waitFor(() => {
      expect(mocks.transactionUpdates).toHaveLength(1);
    });
    const write = mocks.transactionUpdates[0]?.data;
    expect(write?.locales).toEqual(['tr']);
    // Derived from the registry, never from what the caller held: `ar` leaving
    // the targets must take it out of `rtlLocales` in the same write.
    expect(write?.rtlLocales).toEqual([]);
    expect(write?.updatedAt).toBe('<serverTimestamp>');
  });

  it('reports what a pasted list contains before it writes any of it', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings(EMPTY);

    await user.type(
      screen.getByLabelText('Paste locale codes'),
      'fr, pt_BR ar\nklingon, tr, en, fr',
    );

    // fr, pt-BR, ar are new; klingon is not a locale; tr is already targeted;
    // en is the source; fr is repeated. Every one of those is on screen.
    expect(screen.getByText(/3 recognised/)).toBeInTheDocument();
    expect(screen.getByText(/1 RTL/)).toBeInTheDocument();
    expect(screen.getByText(/1 not recognised and will be skipped/)).toBeInTheDocument();
    expect(screen.getByText('klingon')).toBeInTheDocument();
    expect(screen.getByText(/1 already targeted/)).toBeInTheDocument();
    expect(screen.getByText(/en is this project.s source locale/)).toBeInTheDocument();
    expect(screen.getByText(/Repeated in the list, counted once/)).toBeInTheDocument();

    // Nothing has been written while all of that was being reported.
    expect(mocks.runTransaction).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Add 3 locales' }));

    await waitFor(() => {
      expect(mocks.transactionUpdates).toHaveLength(1);
    });
    // The registry's spelling, not the paste's: `pt_BR` was typed, `pt-BR` is stored.
    expect(mocks.transactionUpdates[0]?.data.locales).toEqual(['tr', 'de', 'fr', 'pt-BR', 'ar']);
    expect(mocks.transactionUpdates[0]?.data.rtlLocales).toEqual(['ar']);
  });

  it('refuses when the project gained a key between the render and the press', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings(EMPTY);
    // The screen still shows an empty project; the database no longer agrees.
    mocks.transactionKeyCount.value = 7;

    await user.type(screen.getByLabelText('Paste locale codes'), 'fr');
    await user.click(screen.getByRole('button', { name: 'Add 1 locale' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /This project now has 7 keys, so its target locales can no longer be changed/,
    );
    expect(mocks.transactionUpdates).toHaveLength(0);
  });

  it('refuses when the count cannot be read at all, rather than defaulting to empty', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings(EMPTY);
    // A project document with no numeric keyCount. Fail closed: the whole job of
    // this guard is the one write it is there to gate.
    mocks.transactionKeyCount.value = undefined as unknown as number;

    await user.type(screen.getByLabelText('Paste locale codes'), 'fr');
    await user.click(screen.getByRole('button', { name: 'Add 1 locale' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/can no longer be changed/);
    expect(mocks.transactionUpdates).toHaveLength(0);
  });
});

describe('the machine-translation total', () => {
  /**
   * ABSENT IS NOT ZERO. The counters are written as results land, so a project
   * with no `mtUsage` has never had one land — and a `$0.00` would report a
   * measurement nobody took.
   */
  it('says nothing has landed, rather than showing a zero', () => {
    renderSettings(projectFixture());

    expect(
      screen.getByText(/Nothing has been machine-translated in this project yet/),
    ).toBeInTheDocument();
    // No dollar figure anywhere, and no token figure either — the card states
    // the absence instead of printing a total nobody measured.
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/tokens,/)).not.toBeInTheDocument();
  });

  /**
   * Tokens are measured and dollars are derived, so the figure has to read that
   * way: the token count is the large number, the money is the small one, and
   * the caveat is printed rather than tucked into a tooltip.
   *
   * $2.00 by hand: Sonnet at $2/$10 per MTok, halved for the Message Batches
   * price — (1,000,000 × 2 + 200,000 × 10) / 1,000,000 × 0.5.
   */
  it('prints the month’s tokens with the dollars beside them, marked as an estimate', () => {
    const mtUsage: MtUsageByBucket = {
      '2026-09#claude-sonnet-5': {
        inputTokens: 1_000_000,
        outputTokens: 200_000,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        cells: 812,
        // Token buckets send no billable characters; absent would not typecheck, and a zero here
        // says the same thing the writer says.
        charactersSent: 0,
      },
    };
    vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
    try {
      renderSettings(projectFixture({ mtUsage }));

      const figure = screen.getByText(/~1,200,000 tokens/);
      expect(figure).toHaveTextContent('~1,200,000 tokens, ~$2.00 this month');
      expect(
        screen.getByText(/September 2026 · 812 cells translated · claude-sonnet-5/),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/The tokens are measured\. The dollar figure is an estimate/),
      ).toBeInTheDocument();
      // The rate table's own date, so a stale figure is detectable on screen.
      expect(screen.getByText(/rates read on 2026-09-10/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A MONTH SPENT ON GOOGLE HAS NO TOKENS IN IT, and the old card could only say "~0 tokens". The
   * unit is now whichever one the month was actually spent in.
   *
   * $6.00 by hand: 800,000 characters sent, 500,000 of them free, 300,000 billable at $20 per
   * million.
   */
  it('leads with characters when the month was spent on a per-character engine', () => {
    const mtUsage: MtUsageByBucket = {
      '2026-09#google#default': {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        cells: 340,
        charactersSent: 800_000,
      },
    };
    vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
    try {
      renderSettings(projectFixture({ mtUsage }));

      const figure = screen.getByText(/~800,000 characters/);
      expect(figure).toHaveTextContent('~800,000 characters, ~$6.00 this month');
      // NOT a tokens headline of zero, which is what this replaced.
      expect(figure).not.toHaveTextContent('tokens');
      expect(
        screen.getByText(/google: 800,000 characters sent · 0 of 500,000 free remain/),
      ).toBeInTheDocument();
      // SENT, not accepted, and whose number it is.
      const provenance = screen.getByText(/whose results were rejected/);
      expect(provenance).toHaveTextContent(/our record, not the provider/);
      expect(provenance).toHaveTextContent(/billing console is the authority/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says when the spend it holds is from another month', () => {
    const mtUsage: MtUsageByBucket = {
      '2026-08#claude-sonnet-5': {
        inputTokens: 10,
        outputTokens: 10,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        cells: 1,
        // Token buckets send no billable characters; absent would not typecheck, and a zero here
        // says the same thing the writer says.
        charactersSent: 0,
      },
    };
    vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
    try {
      renderSettings(projectFixture({ mtUsage }));
      expect(screen.getByText(/Nothing machine-translated in September 2026/)).toBeInTheDocument();
      expect(
        screen.getByText(/most recent month with any spend is August 2026/),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('what the configured chain can and cannot handle', () => {
  it('names the engines in order, because the order IS the configuration', () => {
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }));
    expect(screen.getByText('google → deepl → claude')).toBeInTheDocument();
  });

  it('resolves an unset chain to the default rather than showing nothing', () => {
    // A project that has never been configured translates through the default
    // chain, and a card that said "no engines" about it would be wrong in the
    // direction that stops somebody investigating.
    renderSettings(projectFixture());
    expect(screen.getByText('google → deepl → claude')).toBeInTheDocument();
  });

  it('says plainly that a chain of character engines can produce no plurals at all', () => {
    // The product owner's sentence, 2026-09-11: "The Settings screen should say
    // plainly which key types the configured chain can and cannot handle,
    // rather than leaving the user to discover it from a queue that never
    // drains." With no Claude in the chain, that is every plural key.
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl'] }));

    expect(
      screen.getByText(/no engine in this list can produce them in any of the 55 target locales/),
    ).toBeInTheDocument();
    // And the reason, in the arithmetic's own words rather than "unsupported".
    expect(screen.getByText(/cannot invent the missing forms/)).toBeInTheDocument();
  });

  it('says text keys are fine in the same breath, so the refusal is about the key TYPE', () => {
    // THE CONTROL. Both lines are rendered from the same loop over the same
    // chain; if the card refused everything, or claimed everything, one of these
    // two assertions would fail. A test that only read the plural line could not
    // tell those apart.
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl'] }));
    const text = screen.getByText(/^Text keys:/).parentElement;
    expect(text).toHaveTextContent('nothing about the key type stops these engines producing them');
  });

  it('does NOT claim the engines are configured or carry the locales', () => {
    // THE HONEST LIMIT, and it is on screen rather than in a comment. A browser
    // cannot call a list-languages endpoint, so a card that implied it had
    // checked would be worse than one that said nothing at all.
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }));
    const caveat = screen.getByText(/arithmetic over plural categories/);
    expect(caveat).toHaveTextContent('carries a particular LOCALE');
    // And it points at the place the measured answer lives.
    expect(caveat).toHaveTextContent('Needs attention filter');
  });

  it('refuses the whole project when the document still carries the removed mtProvider field', () => {
    const project = projectFixture();
    renderSettings({ ...project, mtProvider: 'deepl' } as typeof project);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('switched off for this project');
    expect(alert).toHaveTextContent('"deepl"');
    expect(alert).toHaveTextContent('mtProviderChain');
  });
});

describe('what this deploy can actually call', () => {
  /**
   * THE BUG THIS REPLACES, measured 2026-09-14. The card printed "Plural keys: this chain can
   * produce them in all 1 target locale" on a deployment where `SECRETS_WITH_A_VERSION` is empty
   * and no cell of any kind could be translated. The capability sentence was true and read as a
   * readiness claim, because nothing else on the card was about readiness.
   */
  it('says nothing can be translated today, and does not bury it under the capability list', () => {
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }));

    expect(screen.getByText('Credentials in this deploy')).toBeInTheDocument();
    // `google` is unknowable from a browser, so the wording is "known to be callable", not "has a
    // credential" — the two are different claims and only one of them is true here.
    expect(screen.getByText(/No engine in this list is known to be callable/)).toBeInTheDocument();
  });

  it('names the missing secret per engine, and says which one it cannot check', () => {
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }));

    expect(
      screen.getByText(/ANTHROPIC_API_KEY is not set, so this engine is skipped/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/DEEPL_API_KEY is not set, so this engine is skipped/),
    ).toBeInTheDocument();
    // Cloud Translation v3 takes no API key at all: it authenticates as the service account, so
    // no constant in this build can report it either way. Stated, not guessed.
    expect(screen.getByText(/no API key to check/)).toBeInTheDocument();
    expect(screen.getByText(/This panel cannot see either/)).toBeInTheDocument();
  });

  it('spells out the plural consequence, which is the one somebody plans around', () => {
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }));

    const consequence = screen.getByText(/Plural keys therefore stay in the source language/);
    expect(consequence).toHaveTextContent('claude');
    expect(consequence).toHaveTextContent('ANTHROPIC_API_KEY');
    expect(consequence).toHaveTextContent('Setting it and redeploying resolves it');
  });

  it('keeps the capability statement, separately headed, rather than deleting it', () => {
    // The fix is separation, not suppression: the chain's arithmetic is still true and still
    // useful, and it is what becomes relevant the moment a credential lands.
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }));

    expect(
      screen.getByText('What the engines could produce, credentials aside'),
    ).toBeInTheDocument();
    const plural = screen.getByText(/^Plural keys:/).parentElement;
    expect(plural).toHaveTextContent(
      'nothing about the key type stops these engines producing them',
    );
  });

  it('does not say a chain with no plural engine is blocked by a missing credential', () => {
    /*
     * THE CONTROL, and the one that makes the others mean something. With `claude` out of the
     * chain, plurals are impossible for a reason that has nothing to do with credentials — and the
     * credential paragraph must NOT appear, or it would be offering a fix that fixes nothing.
     */
    renderSettings(projectFixture({ mtProviderChain: ['google', 'deepl'] }));

    expect(screen.queryByText(/Plural keys therefore stay in the source language/)).toBeNull();
    expect(screen.getByText('Credentials in this deploy')).toBeInTheDocument();
  });
});

describe('automatic re-translation', () => {
  /**
   * The one setting this screen writes, and the reason it has to be here: the
   * Import screen's consequence note ends "Automatic re-translation is off —
   * turn it on in Settings", with `Settings` a link to this tab. Without the
   * switch, that link is a dead end.
   */
  it('writes the flag and moves updatedAt with it', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings();

    const toggle = screen.getByRole('checkbox', {
      name: /Re-translate outdated strings automatically/,
    });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);

    await waitFor(() => {
      expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    });
    const [ref, data] = mocks.updateDoc.mock.calls[0] as [{ path: unknown[] }, unknown];
    expect(ref.path).toEqual([{}, 'projects', 'prj_8f2k1']);
    expect(data).toEqual({
      autoRetranslateOutdated: true,
      updatedAt: '<serverTimestamp>',
    });
  });

  it('shows the project’s current position rather than a default', () => {
    renderSettings(projectFixture({ autoRetranslateOutdated: true }));
    expect(
      screen.getByRole('checkbox', { name: /Re-translate outdated strings automatically/ }),
    ).toBeChecked();
  });

  it('says so when the write fails', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mocks.updateDoc.mockRejectedValue(new Error('PERMISSION_DENIED'));
    renderSettings();

    await user.click(
      screen.getByRole('checkbox', { name: /Re-translate outdated strings automatically/ }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That setting did not save: PERMISSION_DENIED',
    );
  });
});

describe('the SDK snippet', () => {
  /**
   * A7, settled: the artboard's `loop_tms: ^1.4.0` is a mock brand at a version
   * of a package that does not exist, and its `Locapush.init` is missing
   * `bundledAssetsPath` — the parameter that makes the first launch work with no
   * network. What the card prints is the agreed API, and the base URL is the
   * bucket's real one, because there is no CDN domain.
   *
   * TWO VALUES CHANGED ON 2026-09-14 AND THIS TEST HELD THE OLD ONES. It asserted the Firebase
   * DEFAULT bucket, which serves 404 NoSuchBucket to an unauthenticated client, and it said
   * nothing at all about the dependency — so `path: packages/locapush_flutter`, which resolves only
   * inside this monorepo, was green for as long as it shipped. Both now come from `@locapush/shared`
   * and both are asserted against those constants rather than against a literal typed twice.
   */
  it('shows the agreed Locapush.init and not the artboard’s mock brand', () => {
    renderSettings();

    const block = screen.getByText('# pubspec.yaml').closest('pre');
    expect(block).not.toBeNull();
    const text = block?.textContent ?? '';

    expect(text).toContain('locapush_flutter');
    expect(text).not.toContain('loop_tms');
    expect(text).not.toContain('^1.4.0');
    expect(text).not.toContain('ota.looptms.dev');

    // A real app is a different repository: a git dependency pinned to a tag, never a path.
    expect(text).toContain(`url: ${SDK_GIT_URL}`);
    expect(text).toContain(`ref: ${SDK_GIT_REF}`);
    expect(text).toContain(`path: ${SDK_PACKAGE_PATH}`);
    expect(text).not.toContain('path: packages/locapush_flutter\n');

    expect(text).toContain("projectId: 'prj_8f2k1'");
    expect(text).toContain(`bundleBaseUrl: '${DEFAULT_BUNDLE_BASE_URL}'`);
    // The bucket the publisher writes to, which is NOT the Firebase default one.
    expect(text).toContain(BUNDLES_BUCKET);
    expect(text).not.toContain('firebasestorage.app');
    expect(text).toContain("bundledAssetsPath: 'assets/locapush'");
    // `fallbackLocale` is the project's source locale, not a hard-coded `en`.
    expect(text).toContain("fallbackLocale: 'en'");
  });

  it('follows the project’s own source locale', () => {
    renderSettings(projectFixture({ sourceLocale: 'de' }));
    const block = screen.getByText('# pubspec.yaml').closest('pre');
    expect(block?.textContent ?? '').toContain("fallbackLocale: 'de'");
  });

  /**
   * The copy has to be the rendered text, character for character — the whole
   * reason the snippet is built as spans rather than as a string with a
   * highlighter over it. The rendered text is rebuilt here from the DOM, so this
   * fails if the block and the clipboard ever come from two different places.
   */
  it('copies exactly what it renders', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSettings();

    const block = screen.getByText('# pubspec.yaml').closest('pre');
    const rendered = [...(block?.children ?? [])].map((line) => line.textContent ?? '').join('\n');
    // Liveness control: the reconstruction found real lines, not an empty list.
    expect(rendered).toContain('await Locapush.init(');

    await user.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await navigator.clipboard.readText()).toBe(rendered);
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  /**
   * THE PLACEHOLDER TEST IS GONE, AND ITS ABSENCE IS THE POINT.
   *
   * It used to set the Firebase web config's `storageBucket` to `''` and assert the snippet printed
   * `https://<storage-bucket-url>`. That whole path existed because the bundle URL was derived from
   * a build-time env var that could be missing. It is now a constant in `@locapush/shared`, so there is
   * no state in which the panel does not know the URL, and a test for one would be testing a branch
   * that cannot be reached. What replaced it is the first test above, which asserts the printed URL
   * IS the shared constant, and `packages/shared/test/bundles-bucket.test.ts`, which asserts that
   * constant is what the publisher writes to.
   */
});
