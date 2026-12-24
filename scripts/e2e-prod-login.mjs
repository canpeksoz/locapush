/**
 * `pnpm e2e:prod:login`: sign in to the PRODUCTION panel once, by hand, in a visible browser, and
 * save that session on this machine for `pnpm test:e2e:prod`.
 *
 *   pnpm e2e:prod:login
 *   pnpm e2e:prod:login -- --url http://127.0.0.1:36173 --out /tmp/x.json   # rehearse on an emulator panel
 *
 * WHAT HAPPENS. A Chromium window opens at the panel (`https://__FIREBASE_PROJECT_ID__.web.app`, read from
 * `.firebaserc` and `firebase.json`). You press "Sign in with Google" and pick your @locapush.com
 * account. The script waits (up to 5 minutes) until the page is signed in, saves the session and
 * closes the window. It never clicks anything for you.
 *
 * WHAT IS SAVED, AND WHERE. `local-auth/prod-state.json` (gitignored; `check:tracked` explains it),
 * mode 0600, holding only the panel origin's Firebase Auth IndexedDB, which is where Firebase keeps
 * the signed-in user. No cookies, no localStorage, no Firestore cache (`onlyAuth`). The file holds a
 * refresh token: it is as good as a signed-in browser. Delete it to sign out of the test.
 *
 * THE WINDOW IS GUARDED TOO. The same write guard the test uses runs here in `login` mode: signing in
 * is allowed, every Firestore write, every callable that is not read-only and every Storage upload
 * is blocked. The script itself prints the account's email and the file path, and nothing else.
 *
 * GOOGLE AND AUTOMATED BROWSERS. Google can refuse to sign in to a browser it sees as automated
 * ("This browser or app may not be secure"). The script therefore launches the installed Google
 * Chrome (`channel: 'chrome'`) without the automation banner when Chrome is installed, and falls
 * back to Playwright's Chromium otherwise. `TMS_E2E_LOGIN_CHANNEL=chromium` forces the fallback.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import {
  AUTH_DATABASE,
  PROD_STATE_PATH,
  onlyAuth,
  productionPanelUrl,
  savedUsers,
} from '../e2e/support/prod-target.ts';
import { installWriteGuard } from '../e2e/support/write-guard.ts';

const TIMEOUT_MS = 5 * 60 * 1000;

function option(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

const production = productionPanelUrl();
const panel = new URL(option('--url') ?? production).origin;
const out = resolve(option('--out') ?? PROD_STATE_PATH);
if (panel !== new URL(production).origin && out === PROD_STATE_PATH) {
  console.error(
    `--url ${panel} is not production; pass --out so the production session is not overwritten.`,
  );
  process.exit(1);
}

const channel = process.env.TMS_E2E_LOGIN_CHANNEL ?? 'chrome';
let browser;
try {
  browser = await chromium.launch({
    headless: false,
    ...(channel === 'chromium' ? {} : { channel }),
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--disable-blink-features=AutomationControlled'],
  });
} catch (error) {
  if (channel === 'chromium') throw error;
  console.error(`Could not start ${channel} (${String(error).split('\n')[0]}); using Chromium.`);
  browser = await chromium.launch({
    headless: false,
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--disable-blink-features=AutomationControlled'],
  });
}

const context = await browser.newContext({ viewport: null, serviceWorkers: 'block' });
const guard = await installWriteGuard(context, { mode: 'login' });
const page = await context.newPage();
await page.goto(panel);
console.log(`Sign in with your @locapush.com Google account in the window that opened (${panel}).`);
console.log('Waiting up to 5 minutes...');

/**
 * The signed-in user's email, read from Firebase Auth's own IndexedDB, or '' while signed out.
 * Runs in the page (`page.evaluate`), where `indexedDB` is the browser's.
 */
function signedInEmail(name) {
  /* global indexedDB */
  return new Promise((done) => {
    const open = indexedDB.open(name);
    open.onerror = () => done('');
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('firebaseLocalStorage')) {
        db.close();
        done('');
        return;
      }
      const all = db
        .transaction('firebaseLocalStorage')
        .objectStore('firebaseLocalStorage')
        .getAll();
      all.onerror = () => done('');
      all.onsuccess = () => {
        const user = all.result.map((row) => row.value).find((value) => value?.uid !== undefined);
        db.close();
        done(user === undefined ? '' : String(user.email ?? user.uid));
      };
    };
  });
}

const deadline = Date.now() + TIMEOUT_MS;
let email = '';
while (Date.now() < deadline) {
  // Both UIs: the old Projects screen, or the redesign's workspace shell.
  const shell = page
    .getByRole('heading', { name: 'Projects', level: 1 })
    .or(page.locator('[data-ui="v2"] nav[aria-label="Main"]'));
  email = await page.evaluate(signedInEmail, AUTH_DATABASE).catch(() => '');
  if (
    email !== '' &&
    (await shell
      .first()
      .isVisible()
      .catch(() => false))
  )
    break;
  email = '';
  if (page.isClosed()) {
    console.error('The window was closed before signing in finished. Nothing was saved.');
    await browser.close().catch(() => undefined);
    process.exit(1);
  }
  await sleep(1000);
}

if (email === '') {
  await browser.close();
  console.error('Not signed in after 5 minutes. Nothing was saved.');
  process.exit(1);
}

const state = onlyAuth(await context.storageState({ indexedDB: true }), panel);
const users = savedUsers(state);
await browser.close();
if (users === 0) {
  console.error(
    'The page was signed in but the saved state holds no Auth user. Nothing was saved.',
  );
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
writeFileSync(out, `${JSON.stringify(state)}\n`, { mode: 0o600 });
chmodSync(out, 0o600);
console.log(`Signed in as ${email}. Session saved to ${out}`);
if (guard.blocked.length > 0) {
  console.log(`The guard blocked ${String(guard.blocked.length)} write(s) while you signed in.`);
}
