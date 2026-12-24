/**
 * Prove that PRODUCTION Hosting tells a browser to revalidate the page on every route.
 *
 * WHY THIS EXISTS, measured on 2026-11-12. `firebase.json` set `Cache-Control: no-cache` on
 * `/index.html` only. Nobody opens `/index.html`: every address a person uses (`/w/operator`,
 * `/w/operator/p/<id>/releases`) is a rewrite to it, and those were served with Hosting's default
 * `max-age=3600`. After a deploy a browser went on running the previous build for up to an hour,
 * per address: the panel walked right after the 2026-11-12 deploy was still the old one, while
 * `curl /index.html` (what every deploy record compared) already served the new one.
 *
 * The check asks production, not the config: a route, the root and `/index.html` must answer
 * `no-cache`, and the entry chunk the page names must answer `immutable` (the control that the
 * broad rule did not swallow the assets rule). Run after every hosting deploy.
 *
 *   node scripts/check-hosting-cache.mjs [origin]
 */
import { PRODUCTION_HOSTING_ORIGIN } from '../packages/shared/src/deployment.ts';
const origin = process.argv[2] ?? PRODUCTION_HOSTING_ORIGIN;
const failures = [];

async function cacheControl(path) {
  const response = await fetch(`${origin}${path}`, { redirect: 'manual' });
  return {
    status: response.status,
    value: response.headers.get('cache-control') ?? '(none)',
    response,
  };
}

for (const path of [
  '/',
  '/index.html',
  '/app.html',
  '/w/operator',
  '/w/operator/p/any-project/releases',
]) {
  const { status, value } = await cacheControl(path);
  const ok = status === 200 && value.includes('no-cache');
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${path}: ${String(status)} cache-control: ${value}`);
  if (!ok) failures.push(path);
}

// The SPA lives in app.html since the landing page took index.html (2026-12-18).
const page = await (await fetch(`${origin}/app.html`)).text();
const entry = /assets\/index-[A-Za-z0-9_-]+\.js/.exec(page)?.[0];
if (entry === undefined) {
  console.log('  BAD app.html names no entry chunk');
  failures.push('entry chunk');
} else {
  const { status, value } = await cacheControl(`/${entry}`);
  const ok = status === 200 && value.includes('immutable');
  console.log(`  ${ok ? 'ok ' : 'BAD'} /${entry}: ${String(status)} cache-control: ${value}`);
  if (!ok) failures.push(entry);
}

if (failures.length > 0) {
  console.error(`\nhosting cache headers are wrong for: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nevery route revalidates the page, and the hashed assets are immutable.');
