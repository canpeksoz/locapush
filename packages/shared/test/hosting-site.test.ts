/**
 * `PRODUCTION_HOSTING_SITE` and `firebase.json`'s `hosting.site` are the same fact stored twice:
 * the deploy reads the JSON, while the scripts and the e2e prod target read the constant. If they
 * drift, the panel ships to one site and every check probes the other.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PRODUCTION_HOSTING_ORIGIN, PRODUCTION_HOSTING_SITE } from '../src/deployment';

const FIREBASE_JSON = fileURLToPath(new URL('../../../firebase.json', import.meta.url));

describe('the production Hosting site', () => {
  it('is the site firebase.json deploys to', () => {
    const config = JSON.parse(readFileSync(FIREBASE_JSON, 'utf8')) as {
      hosting?: { site?: unknown };
    };
    expect(PRODUCTION_HOSTING_SITE).not.toBe('');
    expect(config.hosting?.site).toBe(PRODUCTION_HOSTING_SITE);
  });

  it('is the origin the scripts default to', () => {
    expect(PRODUCTION_HOSTING_ORIGIN).toBe(`https://${PRODUCTION_HOSTING_SITE}.web.app`);
  });
});
