import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportPlan } from '@/lib/import/diff';
import type { ImportHistoryItem } from '@/lib/import/history';
import { exportTranslations } from '@/lib/export';
import ImportExportPage from '@/v2/pages/import-export/ImportExportPage';
import { UiRoot } from '@/ui/root';
import { expectNoAxeViolations, THEMES } from '../../ui/helpers';
import { forbiddenIn, PROJECT_ID, makeKey, makeProject, query, renderPage } from './harness';

const state = vi.hoisted(
  (): {
    project: unknown;
    keys: unknown;
    history: unknown;
    run: ReturnType<typeof vi.fn>;
    result: unknown;
    pending: boolean;
  } => ({
    result: null,
    pending: false,
    project: undefined,
    keys: undefined,
    history: undefined,
    run: undefined as never,
  }),
);

vi.mock('@/v2/data/project', () => ({
  useProjectId: () => 'p1',
  useWorkspaceId: () => 'operator',
  useProjectDoc: () => state.project,
  useProjectKeys: () => state.keys,
  useImportHistory: () => state.history,
  useImportRun: () => ({
    run: state.run,
    reset: vi.fn(),
    isPending: state.pending,
    result: state.result,
    error: null,
    translateError: null,
  }),
  useCurrentUser: () => ({
    uid: 'u-me',
    email: 'cempekoz@locapush.com',
    displayName: 'Cem Peköz',
  }),
}));

// Item 3: the export's arguments are observed; the bytes are still the real writer's.
const exportSpy = vi.hoisted(() => ({ download: vi.fn() }));
vi.mock('@/lib/export', async (orig) => {
  const real = await orig<typeof import('@/lib/export')>();
  return {
    ...real,
    exportTranslations: vi.fn(real.exportTranslations),
    downloadBlob: exportSpy.download,
  };
});

const PATH = `/w/operator/p/${PROJECT_ID}/import-export`;
const PATTERN = '/w/:ws/p/:project/import-export';

function arbFile(): File {
  return new File(
    [JSON.stringify({ '@@locale': 'en', 'paywall.title': 'Go Pro', welcome: 'Hello there' })],
    'app_en.arb',
    { type: 'application/json' },
  );
}

describe('ImportExportPage', () => {
  beforeEach(() => {
    state.project = query(makeProject());
    state.keys = query([
      makeKey('welcome', { en: 'Hello', tr: 'Merhaba', de: 'Hallo' }),
      makeKey('kept.only.in.project', { en: 'Stay', tr: 'Kal', de: 'Bleib' }),
    ]);
    state.history = query([]);
    state.run = vi.fn();
    state.result = null;
    state.pending = false;
  });

  for (const theme of THEMES) {
    it(`renders in ${theme} with no axe violations`, async () => {
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN, theme });
      expect(screen.getByRole('list', { name: 'Import steps' })).toHaveTextContent('Upload');
      expect(screen.getByRole('radiogroup', { name: 'Format' })).toBeInTheDocument();
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
    });
  }

  it('goes upload → review → confirm and never deletes a key', async () => {
    const user = userEvent.setup();
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByText(/Imports never delete keys/)).toBeInTheDocument();

    await user.upload(screen.getByLabelText('Choose a file to import'), arbFile());
    const next = await screen.findByRole('button', { name: 'Review changes' });
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
    await user.click(next);

    const table = screen.getByRole('table');
    expect(within(table).getByText('paywall.title')).toBeInTheDocument();
    expect(within(table).getByText('New')).toBeInTheDocument();
    expect(within(table).getByText('Updated')).toBeInTheDocument();
    expect(within(table).queryByText('kept.only.in.project')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const confirm = screen.getByRole('button', { name: 'Import 2 changes' });
    await user.click(confirm);

    expect(state.run).toHaveBeenCalledTimes(1);
    const [plan, options] = state.run.mock.calls[0] as [ImportPlan, { translate: boolean }];
    // Item 5a: the run names its file, which is what the history entry records.
    expect(options).toEqual({ translate: true, file: { fileName: 'app_en.arb', format: 'arb' } });
    const written = plan.writes.map((write) => write.keyName).sort();
    expect(written).toEqual(['paywall.title', 'welcome']);
    // The key the file does not mention is not in the plan at all: nothing can delete it.
    expect(written).not.toContain('kept.only.in.project');
  });

  // 2026-11-18: a file that changes nothing showed "0 new keys", four zero chips and
  // "Nothing here.", which read as a failed upload.
  it('says plainly when a file changes nothing, and offers another file', async () => {
    const user = userEvent.setup();
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    const same = new File([JSON.stringify({ '@@locale': 'en', welcome: 'Hello' })], 'app_en.arb', {
      type: 'application/json',
    });
    await user.upload(screen.getByLabelText('Choose a file to import'), same);
    const next = await screen.findByRole('button', { name: 'Review changes' });
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
    await user.click(next);

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(
      'Nothing to import. This project already has everything in this file.',
    );
    expect(status).toHaveTextContent('1 string matches what is stored. No key would change.');
    expect(screen.queryByText('Nothing here.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Choose another file' }));
    expect(screen.getByText('Drop a file or choose one')).toBeInTheDocument();
  });

  it('a file with changes shows no "Nothing to import" (control)', async () => {
    const user = userEvent.setup();
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    await user.upload(screen.getByLabelText('Choose a file to import'), arbFile());
    const next = await screen.findByRole('button', { name: 'Review changes' });
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
    await user.click(next);
    expect(screen.queryByText(/Nothing to import/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  // Production, 2026-11-12: after a successful import the keys arrive, the plan re-diffs to
  // nothing, and the step asked "Import 0 changes?" with the button, above the green line.
  it('after a successful import keeps the success line and offers no second import', async () => {
    const user = userEvent.setup();
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    await user.upload(screen.getByLabelText('Choose a file to import'), arbFile());
    const next = await screen.findByRole('button', { name: 'Review changes' });
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
    await user.click(next);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    // Control: before the import the step asks the question and offers the button.
    expect(screen.getByRole('heading', { name: 'Import 2 changes?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 2 changes' })).toBeEnabled();

    // The import landed. Any state change re-renders the flow, which then reads the result.
    state.result = { complete: true, created: 1, updated: 1 };
    await user.click(screen.getByRole('checkbox', { name: 'Auto translate new strings' }));

    expect(screen.getByRole('status')).toHaveTextContent('Imported: 1 key added, 1 updated.');
    expect(screen.queryByRole('heading', { name: /^Import \d+ changes?\?$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Import \d+ changes?$/ })).toBeNull();
    expect(document.body).not.toHaveTextContent('Import 0 changes');

    // The way on: back to the Upload step, for another file.
    await user.click(screen.getByRole('button', { name: 'Import another file' }));
    expect(screen.getByText('Drop a file or choose one')).toBeInTheDocument();
  });

  // Production, 2026-11-13: while the import ran, its keys streamed in, the live plan re-diffed and
  // the card read "Import 0 changes? 0 new keys" beside "Importing…".
  it('while the import runs, the card keeps the counts that were sent', async () => {
    const user = userEvent.setup();
    // The keys reach the flow from the page, so the page itself has to re-render with the new
    // ones: same tree, rendered again.
    const tree = () => (
      <UiRoot theme="light">
        <MemoryRouter initialEntries={[PATH]}>
          <Routes>
            <Route path={PATTERN} element={<ImportExportPage />} />
          </Routes>
        </MemoryRouter>
      </UiRoot>
    );
    const view = render(tree());
    await user.upload(screen.getByLabelText('Choose a file to import'), arbFile());
    const next = await screen.findByRole('button', { name: 'Review changes' });
    await waitFor(() => {
      expect(next).toBeEnabled();
    });
    await user.click(next);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Import 2 changes' }));

    // The run is in flight and both keys have already arrived with the file's text.
    state.pending = true;
    state.keys = query([
      makeKey('welcome', { en: 'Hello there', tr: 'Merhaba', de: 'Hallo' }),
      makeKey('paywall.title', { en: 'Go Pro', tr: '', de: '' }),
      makeKey('kept.only.in.project', { en: 'Stay', tr: 'Kal', de: 'Bleib' }),
    ]);
    view.rerender(tree());

    expect(screen.getByRole('heading', { name: 'Import 2 changes?' })).toBeInTheDocument();
    expect(screen.getByText('1 new key')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Importing…' })).toBeDisabled();
    expect(document.body).not.toHaveTextContent('Import 0 changes');
  });

  it('lets the person turn off auto translation for the import', async () => {
    const user = userEvent.setup();
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    await user.upload(screen.getByLabelText('Choose a file to import'), arbFile());
    await user.click(await screen.findByRole('button', { name: 'Review changes' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByLabelText('Auto translate new strings'));
    await user.click(screen.getByRole('button', { name: 'Import 2 changes' }));
    expect(state.run.mock.calls[0]?.[1]).toMatchObject({ translate: false });
  });

  it('exports without deprecated keys unless Include deprecated is ticked (item 3)', async () => {
    state.keys = query([
      makeKey('welcome', { en: 'Hello', tr: 'Merhaba', de: 'Hallo' }),
      makeKey('old.banner', { en: 'Old', tr: 'Eski', de: 'Alt' }, { deprecated: true }),
    ]);
    const user = userEvent.setup();
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    const include = screen.getByRole('checkbox', { name: 'Include deprecated' });
    expect(include).not.toBeChecked();

    const exported = vi.mocked(exportTranslations);
    exported.mockClear();
    await user.click(screen.getByRole('button', { name: /^Download \./ }));
    // The first export loads the zip writer, which takes seconds on a busy machine.
    await waitFor(
      () => {
        expect(exportSpy.download).toHaveBeenCalledTimes(1);
      },
      { timeout: 30_000 },
    );
    expect(exported.mock.calls[0]?.[1]).toMatchObject({ includeDeprecated: false });

    await user.click(include);
    await user.click(screen.getByRole('button', { name: /^Download \./ }));
    await waitFor(() => {
      expect(exportSpy.download).toHaveBeenCalledTimes(2);
    });
    expect(exported.mock.calls[1]?.[1]).toMatchObject({ includeDeprecated: true });
  });

  it('offers no Include deprecated in a project without deprecated keys (control)', () => {
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByRole('button', { name: /^Download \./ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Include deprecated' })).toBeNull();
  });

  describe('XLIFF (2026-11-17)', () => {
    function xliffFile(targets: readonly string[]): File {
      const units = targets
        .map(
          (target, index) =>
            `<trans-unit id="k${String(index)}"><source>S${String(index)}</source><target>${target}</target></trans-unit>`,
        )
        .join('');
      return new File(
        [
          `<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2"><file source-language="en" target-language="tr" datatype="plaintext" original="x"><body>${units}</body></file></xliff>`,
        ],
        'tr.xliff',
        { type: 'application/xml' },
      );
    }

    it('imports an XLIFF file and records its format', async () => {
      const user = userEvent.setup();
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      await user.upload(screen.getByLabelText('Choose a file to import'), xliffFile(['Bir']));
      const next = await screen.findByRole('button', { name: 'Review changes' });
      await waitFor(() => {
        expect(next).toBeEnabled();
      });
      await user.click(next);
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      await user.click(screen.getByRole('button', { name: /^Import \d+ change/ }));
      expect(state.run.mock.calls[0]?.[1]).toMatchObject({
        file: { fileName: 'tr.xliff', format: 'xliff' },
      });
    });

    it('counts the strings it refused for their placeholder tags', async () => {
      const user = userEvent.setup();
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      await user.upload(
        screen.getByLabelText('Choose a file to import'),
        xliffFile(['Bir <x id="1"/>', 'İki <ph id="2">%@</ph>', 'Üç']),
      );
      await screen.findByRole('button', { name: 'Review changes' });
      expect(
        screen.getByText(/^2 strings were not read: the file marks their placeholders with tags/),
      ).toBeInTheDocument();
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
    });

    it('names a damaged XLIFF file as damaged, and an unreadable other file generically', async () => {
      const user = userEvent.setup();
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      const input = screen.getByLabelText('Choose a file to import');
      await user.upload(input, new File(['<xliff version="1.2"><file>'], 'tr.xliff'));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This XLIFF file is damaged, so nothing was read. Export it again from your tool.',
      );
      // Control: a broken JSON file still gets the generic sentence.
      await user.upload(input, new File(['{ "a": '], 'en.json'));
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(
          'This file could not be read. Use JSON, ARB, CSV, XLSX or XLIFF.',
        );
      });
    });

    it('says nothing about refused strings when there are none (control)', async () => {
      const user = userEvent.setup();
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      await user.upload(
        screen.getByLabelText('Choose a file to import'),
        xliffFile(['Bir', 'İki']),
      );
      // Liveness: the file was read and is on screen, so the absence below means something.
      expect(await screen.findByText('tr.xliff')).toBeInTheDocument();
      expect(screen.queryByText(/not read: the file marks/)).toBeNull();
    });

    it('offers XLIFF as a fifth export card and exports it zipped under the project name', async () => {
      const user = userEvent.setup();
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      const group = screen.getByRole('radiogroup', { name: 'Format' });
      expect(within(group).getAllByRole('radio')).toHaveLength(5);
      await user.click(within(group).getByRole('radio', { name: /XLIFF/ }));
      const exported = vi.mocked(exportTranslations);
      exported.mockClear();
      await user.click(screen.getByRole('button', { name: 'Download .zip' }));
      await waitFor(() => {
        expect(exportSpy.download).toHaveBeenCalled();
      });
      expect(exported.mock.calls[0]?.[0]).toBe('xliff');
      expect(exported.mock.calls[0]?.[1]).toMatchObject({ projectName: 'Cobalt' });
    });
  });

  it('picks an export format with the keyboard', async () => {
    const user = userEvent.setup();
    renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
    const csv = screen.getByRole('radio', { name: /CSV/ });
    csv.focus();
    await user.keyboard('{Enter}');
    expect(csv).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Download .csv' })).toBeEnabled();
  });

  describe('Recent imports (item 5a)', () => {
    const DAY = 86_400_000;
    function entry(overrides: Partial<ImportHistoryItem>): ImportHistoryItem {
      return {
        id: 'i1',
        by: 'u1',
        byName: 'Cem',
        at: new Date(Date.now() - 2 * DAY),
        fileName: 'app_en.arb',
        format: 'arb',
        added: 12,
        updated: 40,
        unchanged: 3,
        locales: ['en', 'tr'],
        complete: true,
        ...overrides,
      };
    }

    function historyList(): HTMLElement {
      return screen.getByRole('list', { name: 'Recent imports' });
    }

    for (const theme of THEMES) {
      it(`lists the project's imports, newest first, in ${theme} with no axe violations`, async () => {
        state.history = query([
          entry({}),
          entry({
            id: 'i2',
            byName: 'Mert',
            fileName: 'tr_review.csv',
            format: 'csv',
            added: 0,
            updated: 38,
            locales: ['tr'],
            at: new Date(Date.now() - 3 * DAY),
          }),
        ]);
        renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN, theme });
        const rows = within(historyList()).getAllByRole('listitem');
        expect(rows).toHaveLength(2);
        expect(rows[0]).toHaveTextContent('app_en.arb by Cem');
        expect(rows[0]).toHaveTextContent('+12 new, 40 updated · 2 days ago');
        // One language written and nothing created: the artboard's "38 Turkish updated".
        expect(rows[1]).toHaveTextContent('tr_review.csv by Mert');
        expect(rows[1]).toHaveTextContent('38 Turkish updated · 3 days ago');
        expect(forbiddenIn(document.body)).toEqual([]);
        await expectNoAxeViolations(document.body);
      });
    }

    // Production, 2026-11-12: "walk-import.csv by Cempekoz" (the stored name, made from the
    // address) while the rest of the UI says "Cem Peköz".
    it('names my own imports by my display name, and keeps the stored name for others', () => {
      state.history = query([
        entry({ id: 'mine', by: 'u-me', byName: 'Cempekoz', fileName: 'walk-import.csv' }),
        entry({ id: 'theirs', by: 'u2', byName: 'Mert', fileName: 'tr_review.csv' }),
      ]);
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      const rows = within(historyList()).getAllByRole('listitem');
      expect(rows[0]).toHaveTextContent('walk-import.csv by Cem Peköz');
      expect(rows[0]).not.toHaveTextContent('Cempekoz');
      expect(rows[1]).toHaveTextContent('tr_review.csv by Mert');
    });

    it('says when an import stopped part way, and who when the name is unknown', () => {
      state.history = query([entry({ complete: false, byName: '', added: 5, updated: 0 })]);
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      const row = within(historyList()).getByRole('listitem');
      expect(row).toHaveTextContent('by a teammate');
      expect(row).toHaveTextContent('+5 new, stopped part way');
    });

    it('shows an empty state, and an error instead of an empty list when the read fails', () => {
      const view = renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      expect(screen.getByText('No imports yet.')).toBeInTheDocument();
      view.unmount();

      state.history = query(undefined, new Error('denied'));
      renderPage(<ImportExportPage />, { path: PATH, pattern: PATTERN });
      expect(screen.getByRole('alert')).toHaveTextContent('Recent imports could not be read.');
      expect(screen.queryByText('No imports yet.')).not.toBeInTheDocument();
    });
  });
});
