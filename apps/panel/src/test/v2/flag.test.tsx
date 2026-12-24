import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import { USER } from './fixtures';
import { resetLibMocks } from './lib-mocks';

type Listener = (user: unknown) => void;
const authMocks = vi.hoisted(() => ({ listener: null as Listener | null }));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {
    setCustomParameters() {}
  },
  onAuthStateChanged: (_auth: unknown, listener: Listener) => {
    authMocks.listener = listener;
    return () => {
      authMocks.listener = null;
    };
  },
  signInWithPopup: vi.fn(),
  signOut: vi.fn(async () => {}),
}));
vi.mock('@/lib/projects', async (orig) => ({
  ...(await orig<typeof import('@/lib/projects')>()),
  ...(await import('./lib-mocks')).projectsMock,
}));
vi.mock('@/lib/workspace-home', async (orig) => ({
  ...(await orig<typeof import('@/lib/workspace-home')>()),
  ...(await import('./lib-mocks')).workspaceMock,
}));

beforeEach(() => {
  resetLibMocks();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
});

function signOutEveryone() {
  act(() => authMocks.listener?.(null));
}

function signInCan() {
  act(() => authMocks.listener?.(USER));
}

/** The build default, as `.env.production` sets it (vitest runs in mode `test`, which has none). */
function buildWithFlag(value: 'true' | 'false') {
  vi.stubEnv('VITE_UI_V2', value);
}

describe('the uiV2 flag picks the shell', () => {
  it('flag off: the old app renders exactly as before, and no v2 code is mounted', async () => {
    const view = render(<App />);
    signOutEveryone();
    // The old sign-in card, at the old URL.
    expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/signin');
    expect(view.container.querySelector('[data-ui="v2"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });

  it('flag on (localStorage): the v2 root renders, with its own sign in', async () => {
    window.localStorage.setItem('tms_ui_v2', '1');
    window.history.replaceState(null, '', '/projects');
    const view = render(<App />);
    signOutEveryone();
    // The v2 root is a lazy chunk: its first transform in a cold run can outlast the 1 s default.
    expect(
      await screen.findByRole('button', { name: 'Continue with Google' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/signin');
    expect(view.container.querySelector('[data-ui="v2"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).toBeNull();
  });
});

describe('M7 cutover: the build default, and the old UI at /legacy', () => {
  it('build flag on, nothing in storage: the v2 root at /', async () => {
    buildWithFlag('true');
    const view = render(<App />);
    signOutEveryone();
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/signin');
    expect(window.localStorage.getItem('tms_ui_v2')).toBeNull();
    expect(view.container.querySelector('[data-ui="v2"]')).not.toBeNull();
  });

  it('build flag on: /legacy is the old UI, and it stays under /legacy', async () => {
    buildWithFlag('true');
    window.history.replaceState(null, '', '/legacy');
    const view = render(<App />);
    signOutEveryone();
    expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
    // RequireAuth's `/signin` resolved against the basename.
    expect(window.location.pathname).toBe('/legacy/signin');
    expect(view.container.querySelector('[data-ui="v2"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
  });

  it('build flag on, signed in at /legacy/projects: every old link stays under /legacy', async () => {
    buildWithFlag('true');
    window.history.replaceState(null, '', '/legacy/projects');
    const view = render(<App />);
    signInCan();
    expect(await screen.findByRole('heading', { name: 'Projects', level: 1 })).toBeInTheDocument();
    expect(view.container.querySelector('[data-ui="v2"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Locapush' })).toHaveAttribute(
      'href',
      '/legacy/projects',
    );
    const cobalt = await screen.findByRole('link', { name: /Cobalt/ });
    expect(cobalt).toHaveAttribute('href', '/legacy/p/cobalt/keys');
    // The way back: the same page outside /legacy, which the redesign redirects to Home.
    expect(screen.getByRole('link', { name: 'New interface' })).toHaveAttribute(
      'href',
      '/projects',
    );
  });

  it('flag off (a rollback build): /legacy is still the old UI, with no way to a redesign', async () => {
    buildWithFlag('false');
    window.history.replaceState(null, '', '/legacy/projects');
    render(<App />);
    signInCan();
    expect(await screen.findByRole('heading', { name: 'Projects', level: 1 })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/legacy/projects');
    expect(screen.getByRole('link', { name: 'Locapush' })).toHaveAttribute(
      'href',
      '/legacy/projects',
    );
    expect(screen.queryByRole('link', { name: 'New interface' })).toBeNull();
  });

  it('flag off at /: the old UI at the root, unprefixed, with no "New interface"', async () => {
    buildWithFlag('false');
    window.history.replaceState(null, '', '/projects');
    render(<App />);
    signInCan();
    expect(await screen.findByRole('heading', { name: 'Projects', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Locapush' })).toHaveAttribute('href', '/projects');
    expect(await screen.findByRole('link', { name: /Cobalt/ })).toHaveAttribute(
      'href',
      '/p/cobalt/keys',
    );
    expect(screen.queryByRole('link', { name: 'New interface' })).toBeNull();
  });
});
