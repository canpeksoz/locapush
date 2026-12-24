/**
 * `pnpm setup:project <projectId> [--dry-run] [--api-key K] [--app-id A] [--sender-id S]
 *                                 [--allowed-domain D] [--github-owner O]`
 *
 * Point this working tree at a NEW Firebase project in one command. It edits files and nothing
 * else: no login, no deploy, no network. The console steps it cannot do are listed in
 * `docs/SELF-HOSTING.md`.
 *
 * WHAT IT WRITES
 *   - `.firebaserc`                         default project = <projectId>
 *   - `apps/panel/.env`                     VITE_FIREBASE_PROJECT_ID / _AUTH_DOMAIN / _STORAGE_BUCKET,
 *                                           and _API_KEY / _APP_ID / _MESSAGING_SENDER_ID when given
 *   - `functions/.env.<projectId>`          renamed from `functions/.env.<previous id>`,
 *                                           BUNDLES_BUCKET=<projectId>-bundles, MCP_WEB_API_KEY when
 *                                           given, and MCP_ISSUER_URL empty for a new project: its
 *                                           address exists only after the first deploy
 *   - `packages/shared/src/deployment.ts`   PRODUCTION_PROJECT_ID, and OPERATOR_EMAIL_DOMAIN /
 *                                           SDK_REPOSITORY owner when given
 *   - `firebase.json`                       the Hosting site, for a new project: a project's default
 *                                           site has the project's id. `deployment.ts` repeats it
 *   - `firestore.rules`                     the operator domain, only with --allowed-domain
 *
 * `--dry-run` prints every file it would write with the changed lines, and writes nothing.
 *
 * The previous values are read from `deployment.ts` itself, so the command can be run again to
 * move to another project; the pin tests (`allowed-domain.test.ts`, `bundles-bucket.test.ts`)
 * fail if the files ever disagree afterwards.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEPLOYMENT_TS = 'packages/shared/src/deployment.ts';
export const RULES = 'firestore.rules';
export const FIREBASERC = '.firebaserc';
export const PANEL_ENV = 'apps/panel/.env';
export const FIREBASE_JSON = 'firebase.json';

export interface SetupOptions {
  projectId: string;
  apiKey?: string;
  appId?: string;
  senderId?: string;
  allowedDomain?: string;
  githubOwner?: string;
}

export interface FileChange {
  path: string;
  content: string;
  /** Set when the file is a rename of another one (the old path is removed). */
  renamedFrom?: string;
}

/** Firebase project id rules: 6-30 chars, lowercase letters, digits, hyphens, starts with a letter. */
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export function validate(options: SetupOptions): string[] {
  const problems: string[] = [];
  if (!PROJECT_ID.test(options.projectId)) {
    problems.push(`"${options.projectId}" is not a Firebase project id (6-30 chars, a-z 0-9 -).`);
  }
  if (options.projectId.startsWith('demo-')) {
    problems.push('a demo- project id is emulator-only; give the real production project id.');
  }
  if (options.allowedDomain !== undefined && !DOMAIN.test(options.allowedDomain)) {
    problems.push(`"${options.allowedDomain}" is not a lowercase domain.`);
  }
  if (options.githubOwner !== undefined && !GITHUB_OWNER.test(options.githubOwner)) {
    problems.push(`"${options.githubOwner}" is not a GitHub owner name.`);
  }
  return problems;
}

function constant(source: string, name: string): string {
  const match = new RegExp(`export const ${name} = '([^']*)';`).exec(source);
  if (match?.[1] === undefined) throw new Error(`${DEPLOYMENT_TS} declares no ${name}`);
  return match[1];
}

function setConstant(source: string, name: string, value: string): string {
  // Function replacers throughout: a value containing `$&` or `$1` must be written literally.
  return source.replace(
    new RegExp(`(export const ${name} = ')[^']*(';)`),
    (_match, open: string, close: string) => `${open}${value}${close}`,
  );
}

function setEnv(source: string, name: string, value: string): string {
  const line = new RegExp(`^${name}=.*$`, 'm');
  return line.test(source)
    ? source.replace(line, () => `${name}=${value}`)
    : `${source.replace(/\n?$/, '\n')}${name}=${value}\n`;
}

function rulesPattern(domain: string): string {
  return `^[^@]+@${domain.replaceAll('.', '[.]')}$`;
}

/**
 * Every file change for `options`, computed from the current file contents. `read` returns
 * undefined for a file that does not exist. Pure: nothing is written.
 */
export function planSetup(
  read: (path: string) => string | undefined,
  options: SetupOptions,
): FileChange[] {
  const deployment = read(DEPLOYMENT_TS);
  if (deployment === undefined) throw new Error(`${DEPLOYMENT_TS} is missing`);
  const previousId = constant(deployment, 'PRODUCTION_PROJECT_ID');
  const previousDomain = constant(deployment, 'OPERATOR_EMAIL_DOMAIN');
  const id = options.projectId;
  const isNewProject = id !== previousId;
  const changes: FileChange[] = [];

  // deployment.ts
  let nextDeployment = setConstant(deployment, 'PRODUCTION_PROJECT_ID', id);
  if (options.allowedDomain !== undefined) {
    nextDeployment = setConstant(nextDeployment, 'OPERATOR_EMAIL_DOMAIN', options.allowedDomain);
  }
  if (options.githubOwner !== undefined) {
    nextDeployment = nextDeployment.replace(
      /(github\.com[:/])[^/'"]+(\/locapush\.git)/g,
      `$1${options.githubOwner}$2`,
    );
  }
  if (isNewProject) nextDeployment = setConstant(nextDeployment, 'PRODUCTION_HOSTING_SITE', id);
  changes.push({ path: DEPLOYMENT_TS, content: nextDeployment });

  // firebase.json
  if (isNewProject) {
    const site = `"site": "${constant(deployment, 'PRODUCTION_HOSTING_SITE')}"`;
    const firebaseJson = read(FIREBASE_JSON);
    if (firebaseJson?.includes(site) !== true) {
      throw new Error(`${FIREBASE_JSON} does not contain ${site}; edit it by hand`);
    }
    changes.push({ path: FIREBASE_JSON, content: firebaseJson.replace(site, `"site": "${id}"`) });
  }

  // .firebaserc
  changes.push({
    path: FIREBASERC,
    content: `${JSON.stringify({ projects: { default: id } }, null, 2)}\n`,
  });

  // apps/panel/.env
  const panelEnv = read(PANEL_ENV);
  if (panelEnv === undefined) throw new Error(`${PANEL_ENV} is missing`);
  let nextPanelEnv = panelEnv.replaceAll(`(project: ${previousId})`, `(project: ${id})`);
  nextPanelEnv = setEnv(nextPanelEnv, 'VITE_FIREBASE_PROJECT_ID', id);
  nextPanelEnv = setEnv(nextPanelEnv, 'VITE_FIREBASE_AUTH_DOMAIN', `${id}.firebaseapp.com`);
  nextPanelEnv = setEnv(nextPanelEnv, 'VITE_FIREBASE_STORAGE_BUCKET', `${id}.firebasestorage.app`);
  if (options.apiKey !== undefined) {
    nextPanelEnv = setEnv(nextPanelEnv, 'VITE_FIREBASE_API_KEY', options.apiKey);
  }
  if (options.appId !== undefined) {
    nextPanelEnv = setEnv(nextPanelEnv, 'VITE_FIREBASE_APP_ID', options.appId);
  }
  if (options.senderId !== undefined) {
    nextPanelEnv = setEnv(nextPanelEnv, 'VITE_FIREBASE_MESSAGING_SENDER_ID', options.senderId);
  }
  changes.push({ path: PANEL_ENV, content: nextPanelEnv });

  // functions/.env.<id>
  const previousEnvPath = `functions/.env.${previousId}`;
  const nextEnvPath = `functions/.env.${id}`;
  const functionsEnv = read(nextEnvPath) ?? read(previousEnvPath);
  if (functionsEnv === undefined) throw new Error(`${previousEnvPath} is missing`);
  let nextFunctionsEnv = functionsEnv.replaceAll(`\`${previousId}\``, `\`${id}\``);
  nextFunctionsEnv = setEnv(nextFunctionsEnv, 'BUNDLES_BUCKET', `${id}-bundles`);
  if (isNewProject) nextFunctionsEnv = setEnv(nextFunctionsEnv, 'MCP_ISSUER_URL', '');
  if (options.apiKey !== undefined) {
    nextFunctionsEnv = setEnv(nextFunctionsEnv, 'MCP_WEB_API_KEY', options.apiKey);
  }
  changes.push({
    path: nextEnvPath,
    content: nextFunctionsEnv,
    ...(read(nextEnvPath) === undefined && previousEnvPath !== nextEnvPath
      ? { renamedFrom: previousEnvPath }
      : {}),
  });

  // firestore.rules: the anchored pattern and the built-in literal.
  if (options.allowedDomain !== undefined && options.allowedDomain !== previousDomain) {
    const rules = read(RULES);
    if (rules === undefined) throw new Error(`${RULES} is missing`);
    const before = [rulesPattern(previousDomain), `'${previousDomain}'`];
    for (const needle of before) {
      if (!rules.includes(needle)) {
        throw new Error(`${RULES} does not contain ${needle}; edit it by hand`);
      }
    }
    const nextRules = rules
      .replaceAll(rulesPattern(previousDomain), rulesPattern(options.allowedDomain))
      .replaceAll(`'${previousDomain}'`, `'${options.allowedDomain}'`);
    changes.push({ path: RULES, content: nextRules });
  }

  return changes;
}

const VALUE_FLAGS = ['--api-key', '--app-id', '--sender-id', '--allowed-domain', '--github-owner'];
const USAGE =
  'usage: pnpm setup:project <projectId> [--dry-run] [--api-key K] [--app-id A] [--sender-id S] ' +
  '[--allowed-domain D] [--github-owner O]';

export function parseArgs(argv: string[]): { options: SetupOptions; dryRun: boolean } {
  let projectId: string | undefined;
  let dryRun = false;
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--') continue;
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (VALUE_FLAGS.includes(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--'))
        throw new Error(`${arg} needs a value. ${USAGE}`);
      values.set(arg, value);
      i += 1;
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown flag ${arg}. ${USAGE}`);
    } else if (projectId === undefined) {
      projectId = arg;
    } else {
      throw new Error(`unexpected argument ${arg}. ${USAGE}`);
    }
  }
  if (projectId === undefined) throw new Error(USAGE);
  const options: SetupOptions = { projectId };
  const apiKey = values.get('--api-key');
  const appId = values.get('--app-id');
  const senderId = values.get('--sender-id');
  const allowedDomain = values.get('--allowed-domain');
  const githubOwner = values.get('--github-owner');
  if (apiKey !== undefined) options.apiKey = apiKey;
  if (appId !== undefined) options.appId = appId;
  if (senderId !== undefined) options.senderId = senderId;
  if (allowedDomain !== undefined) options.allowedDomain = allowedDomain;
  if (githubOwner !== undefined) options.githubOwner = githubOwner;
  return { options, dryRun };
}

function changedLines(before: string | undefined, after: string): string[] {
  const old = new Set((before ?? '').split('\n'));
  return after.split('\n').filter((line) => !old.has(line));
}

function main(): void {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const at = (path: string): string => resolve(root, path);
  const read = (path: string): string | undefined =>
    existsSync(at(path)) ? readFileSync(at(path), 'utf8') : undefined;

  const { options, dryRun } = parseArgs(process.argv.slice(2));
  const problems = validate(options);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`setup:project refused: ${problem}`);
    process.exit(1);
  }

  const changes = planSetup(read, options);
  for (const change of changes) {
    const before = read(change.path) ?? (change.renamedFrom ? read(change.renamedFrom) : undefined);
    const lines = changedLines(before, change.content);
    const rename = change.renamedFrom ? ` (renamed from ${change.renamedFrom})` : '';
    console.log(`${dryRun ? 'would write' : 'writing'} ${change.path}${rename}`);
    for (const line of lines) console.log(`    + ${line}`);
    if (dryRun) continue;
    if (change.renamedFrom) renameSync(at(change.renamedFrom), at(change.path));
    writeFileSync(at(change.path), change.content);
  }
  console.log(
    dryRun
      ? `\nDry run: nothing was written. Run again without --dry-run to apply.`
      : `\nDone. Nothing was deployed. Check it with pnpm typecheck, then commit.`,
  );
  if (options.allowedDomain !== undefined) {
    console.log('The tests sign in with locapush.com addresses, so they fail with another domain.');
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
