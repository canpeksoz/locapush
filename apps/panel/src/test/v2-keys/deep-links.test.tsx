import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SIMPLE_KEYS,
  renderV2,
  snapshotOfV2,
  useV2Harness,
  type V2FirestoreMocks,
  type V2Key,
} from './harness';

/**
 * Lane G: the palette's deep links. Enter opens `keys?key=<id>` (the key's sheet, its row scrolled
 * into view); ⌘Enter opens `keys/focus?key=<id>` (focus mode starting at that key).
 */

const mocks: V2FirestoreMocks = vi.hoisted(() => ({
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  onSnapshot: vi.fn(),
  collection: vi.fn(),
  doc: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  limit: vi.fn(),
  serverTimestamp: vi.fn(),
  increment: vi.fn(),
  arrayUnion: vi.fn(),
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
  getDoc: mocks.getDoc,
  getDocs: mocks.getDocs,
  onSnapshot: mocks.onSnapshot,
  orderBy: mocks.orderBy,
  query: mocks.query,
  where: () => ({}),
  limit: mocks.limit,
  serverTimestamp: mocks.serverTimestamp,
  increment: mocks.increment,
  arrayUnion: mocks.arrayUnion,
  runTransaction: mocks.runTransaction,
  writeBatch: mocks.writeBatch,
}));

useV2Harness(mocks);

/*
 * jsdom has no `Element.scrollTo`, and TanStack Virtual scrolls through it (optionally chained, so
 * without this stand-in a scroll is silently nothing). It moves `scrollTop` and fires the event the
 * virtualiser listens for, which is all a browser does that matters here.
 */
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo(
    this: Element,
    options?: ScrollToOptions | number,
  ) {
    const top = typeof options === 'number' ? options : (options?.top ?? 0);
    this.scrollTop = top;
    this.dispatchEvent(new Event('scroll'));
  };
  // The virtualiser clamps a scroll to `scrollHeight - clientHeight`, both 0 in jsdom.
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get: () => 100_000,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
});
afterEach(() => {
  delete (Element.prototype as { scrollTo?: unknown }).scrollTo;
  delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
  delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
});

/** 300 keys, far more than the stubbed viewport paints, so a row deep in the list is off screen. */
const MANY: V2Key[] = Array.from({ length: 300 }, (_, i) => ({
  name: `list.k${String(i).padStart(3, '0')}`,
  en: `Item ${String(i)}`,
  cells: { tr: [`Öğe ${String(i)}`, 'machine'] },
}));

function serve(keys: readonly V2Key[]) {
  mocks.getDocs.mockImplementation((ref: unknown) => {
    const isHistory = JSON.stringify(ref).includes('"history"');
    return Promise.resolve(isHistory ? { docs: [] } : snapshotOfV2(keys));
  });
}

const KEYS_PATH = /^\/w\/operator\/p\/cobalt\/keys$/;

describe('Keys ?key=', () => {
  it('opens that key’s sheet, scrolls its row into the table, and consumes the parameter', async () => {
    serve(MANY);
    renderV2({ path: '/w/operator/p/cobalt/keys?key=list.k250' });
    const sheet = await screen.findByRole('dialog', { name: 'list.k250' });
    expect(within(sheet).getByRole('textbox', { name: 'Description' })).toBeInTheDocument();
    // The modal sheet hides the page from the accessibility tree, hence `hidden: true`.
    const grid = screen.getByRole('grid', { name: 'Translation keys', hidden: true });
    await waitFor(() => {
      expect(grid.querySelector('[data-key="list.k250"]')).not.toBeNull();
    });
    // Control: the top of the list is no longer painted, so the scroll is what brought k250 in.
    expect(grid.querySelector('[data-key="list.k000"]')).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent(KEYS_PATH);
    });
  });

  it('opens nothing without the parameter (control)', async () => {
    serve(MANY);
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    expect(grid.querySelector('[data-key="list.k000"]')).not.toBeNull();
    expect(grid.querySelector('[data-key="list.k250"]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lands on the table for an id the project does not hold', async () => {
    renderV2({ path: '/w/operator/p/cobalt/keys?key=no.such.key' });
    await screen.findByRole('grid', { name: 'Translation keys' });
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent(KEYS_PATH);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

/**
 * Found in production on 2026-11-19: the Overview's "Open <language> in the editor" links to
 * `keys?locale=<code>`, and the Keys page never read the parameter, so "Open Indonesian" opened
 * Turkish, Spanish and Portuguese. Only Focus mode read `locale`.
 */
describe('Keys ?locale=', () => {
  const languagesShown = () =>
    screen.getByRole('button', { name: /^Languages shown: / }).getAttribute('aria-label') ?? '';

  it('shows that language as the first column and consumes the parameter', async () => {
    serve(SIMPLE_KEYS);
    renderV2({ path: '/w/operator/p/cobalt/keys?locale=ja' });
    await screen.findByRole('grid', { name: 'Translation keys' });
    await waitFor(() => {
      expect(languagesShown()).toMatch(/^Languages shown: ja, /);
    });
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent(KEYS_PATH);
    });
  });

  it('keeps the default columns without the parameter (control)', async () => {
    serve(SIMPLE_KEYS);
    renderV2();
    await screen.findByRole('grid', { name: 'Translation keys' });
    expect(languagesShown()).toMatch(/^Languages shown: tr, es, de /);
  });

  it('ignores a language the project does not translate into', async () => {
    serve(SIMPLE_KEYS);
    renderV2({ path: '/w/operator/p/cobalt/keys?locale=xx' });
    await screen.findByRole('grid', { name: 'Translation keys' });
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent(KEYS_PATH);
    });
    expect(languagesShown()).toMatch(/^Languages shown: tr, es, de /);
  });
});

describe('Focus ?key=', () => {
  it('starts at that key in the language the link names', async () => {
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr&key=auth.migration.failed' });
    await screen.findByRole('list', { name: 'Keys to review' });
    expect(screen.getByRole('heading', { name: 'auth.migration.failed' })).toBeVisible();
    expect(screen.getByText('2 of 2 to review')).toBeInTheDocument();
  });

  it('picks a language the key needs review in when the link names none', async () => {
    const keys: V2Key[] = [
      ...SIMPLE_KEYS,
      {
        name: 'later.de_only',
        en: 'Later',
        cells: { tr: ['Sonra', 'reviewed'], es: ['Luego', 'reviewed'], de: ['Später', 'machine'] },
      },
    ];
    serve(keys);
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?key=later.de_only' });
    await screen.findByRole('list', { name: 'Keys to review' });
    expect(screen.getByRole('heading', { name: 'later.de_only' })).toBeVisible();
    // German, not the first target (Turkish), where this key has nothing to review.
    expect(screen.getByRole('textbox', { name: 'German text' })).toHaveValue('Später');
  });

  it('puts a key with nothing to review at the front, so the link still lands on it', async () => {
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr&key=paywall.cta.restore' });
    await screen.findByRole('list', { name: 'Keys to review' });
    expect(screen.getByRole('heading', { name: 'paywall.cta.restore' })).toBeVisible();
  });

  it('starts at the first cell to review without the parameter (control)', async () => {
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    await screen.findByRole('list', { name: 'Keys to review' });
    expect(screen.getByRole('heading', { name: 'auth.keep_it.dismiss_action' })).toBeVisible();
  });
});
