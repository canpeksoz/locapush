import { describe, expect, it } from 'vitest';
import {
  chooseRoot,
  isLegacyPath,
  legacyHref,
  LEGACY_BASENAME,
  newInterfaceHref,
} from '@/root-choice';

describe('chooseRoot (M7 cutover)', () => {
  it('serves the old UI under /legacy whatever the flag says', () => {
    for (const path of ['/legacy', '/legacy/', '/legacy/projects', '/legacy/p/cobalt/keys']) {
      expect(chooseRoot(path, true)).toBe('legacy');
      expect(chooseRoot(path, false)).toBe('legacy');
    }
  });

  it('lets the flag decide everywhere else', () => {
    for (const path of ['/', '/projects', '/p/cobalt/keys', '/w/operator', '/signin']) {
      expect(chooseRoot(path, true)).toBe('v2');
      expect(chooseRoot(path, false)).toBe('old');
    }
  });

  it('matches the prefix as a whole segment, and only in lower case', () => {
    // Control for the cases above: these merely START with the letters of the basename.
    expect(isLegacyPath('/legacyx')).toBe(false);
    expect(isLegacyPath('/legacy-old/p')).toBe(false);
    expect(isLegacyPath('/Legacy/projects')).toBe(false);
    expect(isLegacyPath('/w/operator/legacy')).toBe(false);
    expect(chooseRoot('/legacyx', true)).toBe('v2');
    // ...and the real thing still matches.
    expect(isLegacyPath(LEGACY_BASENAME)).toBe(true);
    expect(LEGACY_BASENAME).toBe('/legacy');
  });
});

describe('legacyHref: "Old interface" opens the old page for the page you are on', () => {
  it('maps each redesigned project page to its old tab', () => {
    expect(legacyHref('/w/operator/p/cobalt')).toBe('/legacy/p/cobalt/keys');
    expect(legacyHref('/w/operator/p/cobalt/keys')).toBe('/legacy/p/cobalt/keys');
    expect(legacyHref('/w/operator/p/cobalt/keys/focus')).toBe('/legacy/p/cobalt/keys');
    expect(legacyHref('/w/operator/p/cobalt/releases')).toBe('/legacy/p/cobalt/publish');
    expect(legacyHref('/w/operator/p/cobalt/import-export')).toBe('/legacy/p/cobalt/import');
    expect(legacyHref('/w/operator/p/cobalt/integrations')).toBe('/legacy/p/cobalt/docs');
    expect(legacyHref('/w/operator/p/cobalt/settings/languages')).toBe('/legacy/p/cobalt/settings');
  });

  it('opens the old project list from every page outside a project', () => {
    for (const path of ['/', '/w/operator', '/w/operator/team', '/w/operator/billing', '/x']) {
      expect(legacyHref(path)).toBe('/legacy/projects');
    }
  });
});

describe('newInterfaceHref: "New interface" is the same page outside /legacy', () => {
  it('keeps the old router path and the query, which the redesign redirects', () => {
    expect(newInterfaceHref('/p/cobalt/publish')).toBe('/p/cobalt/publish');
    expect(newInterfaceHref('/projects', '?q=1')).toBe('/projects?q=1');
    expect(newInterfaceHref('')).toBe('/');
    // Never back under the basename, or the link would reload the old UI.
    expect(newInterfaceHref('/projects').startsWith(LEGACY_BASENAME)).toBe(false);
  });
});
