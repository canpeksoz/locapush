import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { readSpreadsheet } from '@/lib/spreadsheet';
import {
  DESIGN_KEYS,
  renderKeys,
  snapshotOf,
  useKeysHarness,
  type FirestoreMocks,
} from './harness';

const mocks: FirestoreMocks = vi.hoisted(() => ({
  getDocs: vi.fn(),
  onSnapshot: vi.fn(),
  collection: vi.fn(),
  doc: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  limit: vi.fn(),
  serverTimestamp: vi.fn(),
  increment: vi.fn(),
  runTransaction: vi.fn(),
  writeBatch: vi.fn(),
  batchUpdate: vi.fn(),
  batchSet: vi.fn(),
  batchDelete: vi.fn(),
  batchCommit: vi.fn(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));
vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  getDocs: mocks.getDocs,
  onSnapshot: mocks.onSnapshot,
  orderBy: mocks.orderBy,
  query: mocks.query,
  limit: mocks.limit,
  serverTimestamp: mocks.serverTimestamp,
  increment: mocks.increment,
  runTransaction: mocks.runTransaction,
  writeBatch: mocks.writeBatch,
}));

useKeysHarness(mocks);

/** A file the app actually handed to the browser: the name, and the bytes. */
interface Download {
  name: string;
  blob: Blob;
}

const downloads: Download[] = [];
let blobUrls: Map<string, Blob>;
let clickSpy: MockInstance<() => void>;

/**
 * The download path, stubbed at the two points jsdom does not implement.
 *
 * `downloadBlob` makes an object URL, hangs it on an anchor and clicks it, so
 * the object URL is the only handle on the bytes: the map is what turns the
 * anchor's `href` back into the Blob the export produced. Clicking is stubbed
 * as well, because a real click on a `blob:` href makes jsdom log an
 * unimplemented navigation and hands the test nothing.
 */
beforeEach(() => {
  mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
  downloads.length = 0;
  blobUrls = new Map();
  let issued = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    issued += 1;
    const url = `blob:http://localhost/${String(issued)}`;
    blobUrls.set(url, blob);
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const blob = blobUrls.get(this.href);
    if (blob === undefined) throw new Error(`A download was clicked with no blob: ${this.href}`);
    downloads.push({ name: this.download, blob });
  });
});

afterEach(() => {
  clickSpy.mockRestore();
});

/**
 * Radix marks the page outside the dialog inert, which user-event reads in jsdom
 * as `pointer-events: none`.
 */
async function renderLoaded(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderKeys();
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: every number and every cell below comes from these rows.
  expect(screen.getAllByRole('row')).toHaveLength(DESIGN_KEYS.length + 1);
  return user;
}

async function openExport(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: 'Export' }));
  return await screen.findByRole('dialog', { name: 'Export translations' });
}

/** The one download the click produced, waited for — every writer is async. */
async function onlyDownload(): Promise<Download> {
  await waitFor(() => {
    expect(downloads).toHaveLength(1);
  });
  const [only] = downloads;
  if (only === undefined) throw new Error('No download');
  return only;
}

/**
 * The CSV's records, read off the bytes.
 *
 * `Blob.text()` is not usable for this: the UTF-8 decode it performs strips a
 * leading byte-order mark, so a file that had lost the three bytes Excel needs
 * would read back identically to one that still had them. The mark is asserted
 * on the buffer, and only what follows it is decoded.
 */
async function csvLines(blob: Blob): Promise<string[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  return new TextDecoder()
    .decode(bytes.slice(3))
    .split('\r\n')
    .filter((line) => line !== '');
}

const NAMED_TODAY = /^loop-habit-tracker-translations-\d{4}-\d{2}-\d{2}\./;

describe('the Export button reaches a file', () => {
  it('exports the current view as CSV, with only the columns the boxes ask for', async () => {
    const user = await renderLoaded();
    // The outdated filter leaves two of the eight design rows on screen.
    await user.click(screen.getByRole('button', { name: /^Outdated/ }));
    const dialog = await openExport(user);

    // The scope card counts the rows the grid is showing, not the keys loaded.
    expect(within(dialog).getByRole('radio', { name: /^Current view/ })).toHaveAccessibleName(
      'Current view — outdated filter · en, tr, ar · 2 keys',
    );

    await user.click(within(dialog).getByRole('radio', { name: /^CSV/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Status column' }));
    await user.click(within(dialog).getByRole('button', { name: 'Export CSV' }));

    const download = await onlyDownload();
    expect(download.name).toMatch(NAMED_TODAY);
    expect(download.name.endsWith('.csv')).toBe(true);

    const lines = await csvLines(download.blob);
    // Description stayed ticked, Status did not, and the columns are the three
    // on screen — so the header is the answer to both checkboxes at once.
    expect(lines[0]).toBe('Key,Description,en,tr,ar');
    expect(lines.slice(1).map((line) => line.split(',')[0])).toEqual([
      'app.home.empty_state',
      'app.paywall.cta',
    ]);
    // The rows the filter removed are not in the bytes, which is the whole
    // difference between the two scopes.
    expect(lines.join('\n')).not.toContain('app.home.title');
  });

  it('adds a status column per locale only when the box is ticked', async () => {
    const user = await renderLoaded();
    await user.click(screen.getByRole('button', { name: /^Outdated/ }));
    const dialog = await openExport(user);

    await user.click(within(dialog).getByRole('radio', { name: /^CSV/ }));
    expect(within(dialog).getByRole('checkbox', { name: 'Status column' })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Export CSV' }));

    const lines = await csvLines((await onlyDownload()).blob);
    expect(lines[0]).toBe('Key,Description,en,en status,tr,tr status,ar,ar status');
    // The stored status of the row, not a constant: `app.paywall.cta` is
    // outdated in Turkish and reviewed in Arabic.
    expect(lines).toContain(
      'app.paywall.cta,Primary paywall button,Start free trial,source,Ücretsizce deneyin,outdated,ابدأ التجربة المجانية,reviewed',
    );
  });

  it('exports every key and every locale under the whole-project scope', async () => {
    const user = await renderLoaded();
    // Filtered and with `de` off screen: the scope has to override both.
    await user.click(screen.getByRole('button', { name: /^Outdated/ }));
    const dialog = await openExport(user);

    expect(within(dialog).getByRole('radio', { name: /^Whole project/ })).toHaveAccessibleName(
      'Whole project — 8 keys · all 3 locales',
    );

    await user.click(within(dialog).getByRole('radio', { name: /^Whole project/ }));
    await user.click(within(dialog).getByRole('radio', { name: /^CSV/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Status column' }));
    await user.click(within(dialog).getByRole('button', { name: 'Export CSV' }));

    const lines = await csvLines((await onlyDownload()).blob);
    // Source first, then the targets in registry order — `de` has no column on
    // screen at all, so its presence is the scope switch showing.
    expect(lines[0]).toBe('Key,Description,en,ar,de,tr');
    expect(lines).toHaveLength(DESIGN_KEYS.length + 1);
    for (const key of DESIGN_KEYS) {
      expect(lines.some((line) => line.startsWith(`${key.name},`))).toBe(true);
    }
  });

  it('writes a real XLSX workbook under the format the button names', async () => {
    const user = await renderLoaded();
    const dialog = await openExport(user);

    // XLSX is preselected, so the primary button spells it before anything is
    // clicked — the design's `Export XLSX`.
    await user.click(within(dialog).getByRole('button', { name: 'Export XLSX' }));

    const download = await onlyDownload();
    expect(download.name).toMatch(NAMED_TODAY);
    expect(download.name.endsWith('.xlsx')).toBe(true);

    // Read back through the same reader the import lane uses: bytes that no
    // spreadsheet can open would pass any assertion about the file name.
    const { rows } = await readSpreadsheet(download.blob);
    console.log(
      'DBG rows0',
      JSON.stringify(rows[0]),
      'rows1',
      JSON.stringify(rows[1]),
      'len',
      rows.length,
    );
    expect(rows[0]).toEqual([
      'Key',
      'Description',
      'en',
      'en status',
      'tr',
      'tr status',
      'ar',
      'ar status',
    ]);
    expect(rows).toHaveLength(DESIGN_KEYS.length + 1);
    // `fetchKeys` sorts by key name, and the file keeps that order.
    expect(rows[1]?.[0]).toBe('app.home.empty_state');
  });

  it('follows the selected format for the template, and ships no project keys in it', async () => {
    const user = await renderLoaded();
    const dialog = await openExport(user);

    await user.click(within(dialog).getByRole('radio', { name: /^CSV/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Download template' }));

    const download = await onlyDownload();
    expect(download.name).toMatch(
      /^loop-habit-tracker-translation-template-\d{4}-\d{2}-\d{2}\.csv$/,
    );

    const lines = await csvLines(download.blob);
    // The header — and no status column, which nobody fills in by hand.
    expect(lines[0]).toBe('Key,Description,en,tr,ar');
    // Then the example rows, every one of them marked in the key column so the mark survives a
    // spreadsheet opened with the description column hidden.
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(1)) expect(line.startsWith('example.')).toBe(true);
    // And none of the project's own keys: a template goes to an outside translator.
    expect(lines.join('\n')).not.toContain('app.home.title');
  });

  it('says which file it saved, because a download leaves nothing on screen', async () => {
    const user = await renderLoaded();
    const dialog = await openExport(user);

    await user.click(within(dialog).getByRole('radio', { name: /^CSV/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Export CSV' }));

    const download = await onlyDownload();
    expect(await screen.findByRole('status')).toHaveTextContent(`Saved ${download.name}`);
  });
});
