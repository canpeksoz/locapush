/**
 * Deploy the Cloud Functions, and then prove a browser can still reach them.
 *
 * WHY THE CHECK IS PART OF THE DEPLOY RATHER THAN A STEP SOMEBODY REMEMBERS. Measured 2026-09-15
 * in firebase-tools 15.6.0: for a v2 CALLABLE the public invoker binding is written exactly once,
 * by `createV2Function`, and `updateV2Function` has no callable branch at all. So a deploy that
 * creates a function and then dies before that line leaves the function deployed and permanently
 * unreachable, and no later deploy repairs it. That happened on 2026-09-11 and publish and rollback
 * did not work in production for four days.
 *
 * THE CHECK THEREFORE RUNS EVEN WHEN THE DEPLOY FAILS, which is the whole point and the one thing a
 * `&&` would get wrong: a FAILED deploy is precisely the state that produces an unreachable
 * callable. Either failure fails this script.
 *
 * It is not a replacement for reading the deploy's own output. It answers one question — can a
 * browser reach what is deployed right now — and it answers it about PRODUCTION, with no
 * credentials.
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Everything after `pnpm deploy:functions`, so `--only functions:publishRelease` still works. */
const extra = process.argv.slice(2);

const deploy = spawnSync(
  'firebase',
  ['deploy', '--only', extra.length > 0 ? extra.join(',') : 'functions'],
  // Windows: firebase is firebase.cmd, which only a shell resolves; args here are fixed words.
  { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' },
);

const deployFailed = deploy.status !== 0;
if (deployFailed) {
  console.error(
    '\n--- the deploy FAILED. Checking reachability anyway: a part-way deploy is exactly the\n' +
      '--- state that leaves a callable deployed and unreachable forever.\n',
  );
} else {
  console.log(
    '\n--- deploy reported success. Now asking production whether a browser can reach it.\n',
  );
}

const check = spawnSync('node', ['scripts/check-callable-reachability.mjs'], {
  cwd: ROOT,
  stdio: 'inherit',
});

if (deployFailed || check.status !== 0) {
  console.error(
    `\nFAIL: deploy ${deployFailed ? 'failed' : 'succeeded'}, reachability check ` +
      `${check.status === 0 ? 'passed' : 'FAILED'}.`,
  );
  process.exit(1);
}
