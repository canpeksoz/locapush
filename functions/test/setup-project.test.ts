/**
 * `scripts/setup-project.ts`: the one command that points the tree at a new Firebase project.
 *
 * Run against a fake file system built from the REAL files in this checkout, so a placeholder that
 * moved or a constant that was renamed fails here instead of on the day the project is created.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEPLOYMENT_TS,
  FIREBASERC,
  FIREBASE_JSON,
  PANEL_ENV,
  RULES,
  parseArgs,
  planSetup,
  validate,
} from '../../scripts/setup-project.ts';
import {
  OPERATOR_EMAIL_DOMAIN,
  PRODUCTION_PROJECT_ID,
} from '../../packages/shared/src/deployment.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const real = (path: string): string => readFileSync(`${ROOT}${path}`, 'utf8');
const FUNCTIONS_ENV = `functions/.env.${PRODUCTION_PROJECT_ID}`;

function tree(): Map<string, string> {
  return new Map(
    [DEPLOYMENT_TS, FIREBASERC, FIREBASE_JSON, PANEL_ENV, RULES, FUNCTIONS_ENV].map((path) => [
      path,
      real(path),
    ]),
  );
}

function plan(files: Map<string, string>, ...argv: string[]) {
  const { options } = parseArgs(argv);
  return new Map(planSetup((path) => files.get(path), options).map((c) => [c.path, c]));
}

describe('setup:project', () => {
  it('refuses ids that are not production Firebase project ids', () => {
    expect(validate({ projectId: 'locapush-prod' })).toEqual([]);
    expect(validate({ projectId: 'demo-locapush' })).toHaveLength(1);
    expect(validate({ projectId: 'Bad_Id' })).toHaveLength(1);
    expect(validate({ projectId: 'abc' })).toHaveLength(1);
    expect(validate({ projectId: 'locapush-prod', allowedDomain: 'Example.COM' })).toHaveLength(1);
  });

  it('parses flags and the dry-run switch', () => {
    const parsed = parseArgs(['--', 'locapush-prod', '--dry-run', '--api-key', 'k']);
    expect(parsed).toEqual({
      options: { projectId: 'locapush-prod', apiKey: 'k' },
      dryRun: true,
    });
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs(['p', '--nope'])).toThrow(/unknown flag/);
    expect(() => parseArgs(['p', '--api-key'])).toThrow(/needs a value/);
  });

  it('writes every file the new project needs, from the real tree', () => {
    const changes = plan(
      tree(),
      'locapush-prod',
      '--api-key',
      'AIzaTEST',
      '--app-id',
      '1:2:web:3',
      '--sender-id',
      '2',
    );

    expect(JSON.parse(changes.get(FIREBASERC)?.content ?? '')).toEqual({
      projects: { default: 'locapush-prod' },
    });

    const deployment = changes.get(DEPLOYMENT_TS)?.content ?? '';
    expect(deployment).toContain("export const PRODUCTION_PROJECT_ID = 'locapush-prod';");
    expect(deployment).not.toContain(`'${PRODUCTION_PROJECT_ID}'`);

    // The panel deploys to the new project's own site, and both places that name it agree.
    expect(deployment).toContain("export const PRODUCTION_HOSTING_SITE = 'locapush-prod';");
    const firebaseJson = JSON.parse(changes.get(FIREBASE_JSON)?.content ?? '') as {
      hosting: { site: string };
    };
    expect(firebaseJson.hosting.site).toBe('locapush-prod');

    const env = changes.get(PANEL_ENV)?.content ?? '';
    expect(env).toMatch(/^VITE_FIREBASE_PROJECT_ID=locapush-prod$/m);
    expect(env).toMatch(/^VITE_FIREBASE_AUTH_DOMAIN=locapush-prod\.firebaseapp\.com$/m);
    expect(env).toMatch(/^VITE_FIREBASE_STORAGE_BUCKET=locapush-prod\.firebasestorage\.app$/m);
    expect(env).toMatch(/^VITE_FIREBASE_API_KEY=AIzaTEST$/m);
    expect(env).toMatch(/^VITE_FIREBASE_APP_ID=1:2:web:3$/m);
    expect(env).toMatch(/^VITE_FIREBASE_MESSAGING_SENDER_ID=2$/m);

    const functionsEnv = changes.get('functions/.env.locapush-prod');
    expect(functionsEnv?.renamedFrom).toBe(FUNCTIONS_ENV);
    expect(functionsEnv?.content).toMatch(/^BUNDLES_BUCKET=locapush-prod-bundles$/m);
    // The connector of the previous project must not become the issuer of this one.
    expect(functionsEnv?.content).toMatch(/^MCP_ISSUER_URL=$/m);
    expect(functionsEnv?.content).toMatch(/^MCP_WEB_API_KEY=AIzaTEST$/m);

    // No --allowed-domain: the rules are not touched.
    expect(changes.has(RULES)).toBe(false);
  });

  it('moves the operator domain in the constant AND in both places the rules name it', () => {
    const changes = plan(tree(), 'locapush-prod', '--allowed-domain', 'example.com');
    const rules = changes.get(RULES)?.content ?? '';
    const previous = OPERATOR_EMAIL_DOMAIN.replaceAll('.', '[.]');

    expect(rules).toContain('^[^@]+@example[.]com$');
    expect(rules).toContain("'example.com'");
    expect(rules).not.toContain(`@${previous}$`);
    expect(rules).not.toContain(`'${OPERATOR_EMAIL_DOMAIN}'`);
    expect(changes.get(DEPLOYMENT_TS)?.content).toContain(
      "export const OPERATOR_EMAIL_DOMAIN = 'example.com';",
    );
  });

  it('sets the SDK repository owner in both transports', () => {
    const changes = plan(tree(), 'locapush-prod', '--github-owner', 'acme-org');
    const deployment = changes.get(DEPLOYMENT_TS)?.content ?? '';
    expect(deployment).toContain("'https://github.com/acme-org/locapush.git'");
    expect(deployment).toContain("'git@github.com:acme-org/locapush.git'");
  });

  it('keeps the site and the connector address when only a setting of the same project changes', () => {
    const changes = plan(tree(), PRODUCTION_PROJECT_ID, '--allowed-domain', 'example.com');
    const line = (text: string | undefined, name: string) =>
      text?.split('\n').find((l) => l.includes(name));

    expect(changes.has(FIREBASE_JSON)).toBe(false);
    expect(line(changes.get(DEPLOYMENT_TS)?.content, 'PRODUCTION_HOSTING_SITE = ')).toBe(
      line(real(DEPLOYMENT_TS), 'PRODUCTION_HOSTING_SITE = '),
    );
    expect(line(changes.get(FUNCTIONS_ENV)?.content, 'MCP_ISSUER_URL=')).toBe(
      line(real(FUNCTIONS_ENV), 'MCP_ISSUER_URL='),
    );
  });

  it('can be run again to move to another project', () => {
    const files = tree();
    for (const change of plan(files, 'locapush-prod').values()) {
      if (change.renamedFrom) files.delete(change.renamedFrom);
      files.set(change.path, change.content);
    }
    const again = plan(files, 'locapush-two');
    expect(again.get('functions/.env.locapush-two')?.renamedFrom).toBe(
      'functions/.env.locapush-prod',
    );
    expect(again.get(DEPLOYMENT_TS)?.content).toContain(
      "export const PRODUCTION_PROJECT_ID = 'locapush-two';",
    );
  });
});
