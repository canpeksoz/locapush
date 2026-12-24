/**
 * After `vite build`: the panel SPA moves to dist/app.html (firebase.json rewrites every route to it)
 * and the static marketing page in landing/ becomes dist/index.html, so a hard load of "/" is the
 * public page while every panel route, and in-app navigation to "/", still runs the SPA.
 *
 * The public repository has no landing/: there "/" is the panel itself.
 */
import { copyFileSync, cpSync, existsSync } from 'node:fs';

const dist = new URL('../dist/', import.meta.url);
if (!existsSync(new URL('index.html', dist)))
  throw new Error('dist/index.html missing: run vite build first');
copyFileSync(new URL('index.html', dist), new URL('app.html', dist));
const landing = new URL('../landing/', import.meta.url);
const hasLanding = existsSync(landing);
if (hasLanding) cpSync(landing, dist, { recursive: true });
console.log(`staged: dist/app.html (SPA) + dist/index.html (${hasLanding ? 'landing' : 'SPA'})`);
