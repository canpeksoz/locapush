/**
 * The consent step of the MCP sign-in (`docs/mcp-design.md` 7.1 steps 3 and 4).
 *
 * `/connect` is a small page that signs in with Google through Firebase Auth and shows who is
 * asking. `/approve` takes the Firebase ID token, checks that this browser started the request
 * (the cookie set by `/authorize`), creates the person's own space if needed, and hands back the
 * client's redirect URL with a one-time code.
 */
import type { Request, Response } from 'express';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { Auth } from 'firebase-admin/auth';
import { PUBLIC_SITE } from '@locapush/shared';
import { CONSENT_COOKIE } from './config';
import { REQUESTS, newSecret, sha256, type PendingRequest } from './provider';
import { ensureOwnSpace } from './space';

export interface WebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
}

/** Firebase JS SDK, pinned to the panel's version; loaded from Google's CDN by the consent page only. */
const FIREBASE_JS = 'https://www.gstatic.com/firebasejs/12.18.0';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function cookieValue(req: Request, name: string): string | undefined {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

function securityHeaders(res: Response): void {
  // Never framed: a consent button inside someone else's page is a clickjacking target.
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

async function pendingRequest(db: Firestore, id: unknown, now: number) {
  if (typeof id !== 'string' || id === '' || id.includes('/')) return undefined;
  const ref = db.collection(REQUESTS).doc(id);
  const data = (await ref.get()).data() as PendingRequest | undefined;
  if (data === undefined || data.usedAt !== undefined || data.codeHash !== undefined)
    return undefined;
  if (data.expiresAt.toMillis() <= now) return undefined;
  return { ref, data };
}

export function connectPage(db: Firestore, web: () => WebConfig, now: () => number = Date.now) {
  return async (req: Request, res: Response): Promise<void> => {
    securityHeaders(res);
    const found = await pendingRequest(db, req.query.request, now());
    if (found === undefined) {
      res
        .status(400)
        .type('html')
        .send(page('This sign-in link has expired. Start again from your AI app.'));
      return;
    }
    const host = new URL(found.data.redirectUri).host;
    const config = JSON.stringify(web()).replace(/</g, '\\u003c');
    res
      .status(200)
      .type('html')
      .send(
        page(`
<p class="who"><strong>${escapeHtml(found.data.clientName)}</strong> <span class="muted">(name given by the app)</span></p>
<p>wants to create apps, change their strings and publish them in your Locapush account.</p>
<p class="muted">After you allow it, you return to <code>${escapeHtml(host)}</code>.</p>
<p class="muted">By continuing you accept the <a href="${PUBLIC_SITE.terms}" target="_blank" rel="noopener">terms</a>. The <a href="${PUBLIC_SITE.privacy}" target="_blank" rel="noopener">privacy policy</a> says what is stored. What you publish can be read by anyone who has its address.</p>
<button id="allow" type="button">Sign in with Google and allow</button>
<p id="error" class="error" role="alert"></p>
<script type="module">
import { initializeApp } from '${FIREBASE_JS}/firebase-app.js';
import { initializeAuth, inMemoryPersistence, browserPopupRedirectResolver, GoogleAuthProvider, signInWithPopup } from '${FIREBASE_JS}/firebase-auth.js';
// In memory: this page needs the sign-in once and leaves no session behind in the browser.
const auth = initializeAuth(initializeApp(${config}), { persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver });
const button = document.getElementById('allow');
const error = document.getElementById('error');
button.addEventListener('click', async () => {
  button.disabled = true;
  error.textContent = '';
  try {
    const result = await signInWithPopup(auth, new GoogleAuthProvider());
    const idToken = await result.user.getIdToken();
    const response = await fetch('approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ request: ${JSON.stringify(found.ref.id)}, idToken }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Locapush refused the sign-in.');
    // A browser can hold back a link that opens an app until the person clicks it.
    const back = document.createElement('a');
    back.href = body.redirect;
    back.textContent = 'Return to the app';
    button.replaceWith(back);
    location.assign(body.redirect);
  } catch (e) {
    error.textContent = e.message;
    button.disabled = false;
  }
});
</script>`),
      );
  };
}

export function approveHandler(
  db: Firestore,
  auth: Pick<Auth, 'verifyIdToken'>,
  now: () => number = Date.now,
) {
  return async (req: Request, res: Response): Promise<void> => {
    securityHeaders(res);
    const body = (req.body ?? {}) as { request?: unknown; idToken?: unknown };
    const found = await pendingRequest(db, body.request, now());
    if (found === undefined) {
      res
        .status(400)
        .json({ error: 'This sign-in link has expired. Start again from your AI app.' });
      return;
    }
    // The browser that started /authorize holds the nonce; a link sent to someone else does not.
    const [cookieId, nonce] = (cookieValue(req, CONSENT_COOKIE) ?? '').split('.');
    if (
      cookieId !== found.ref.id ||
      nonce === undefined ||
      sha256(nonce) !== found.data.nonceHash
    ) {
      res
        .status(403)
        .json({ error: 'Open this page from the app you are connecting, in the same browser.' });
      return;
    }
    if (typeof body.idToken !== 'string') {
      res.status(400).json({ error: 'Sign in first.' });
      return;
    }
    let person: { uid: string; email: string; name?: string };
    try {
      const decoded = await auth.verifyIdToken(body.idToken, true);
      if (typeof decoded.email !== 'string' || decoded.email_verified !== true) {
        res.status(403).json({ error: 'Your Google account has no verified email address.' });
        return;
      }
      person = {
        uid: decoded.uid,
        email: decoded.email,
        ...(typeof decoded.name === 'string' ? { name: decoded.name } : {}),
      };
    } catch {
      res.status(401).json({ error: 'Google sign-in could not be verified. Try again.' });
      return;
    }
    await ensureOwnSpace(db, person, new Date(now()));
    const code = newSecret();
    const claimed = await db.runTransaction(async (tx) => {
      const fresh = (await tx.get(found.ref)).data() as PendingRequest | undefined;
      if (fresh === undefined || fresh.codeHash !== undefined || fresh.usedAt !== undefined)
        return false;
      tx.update(found.ref, {
        uid: person.uid,
        email: person.email,
        codeHash: sha256(code),
        // The code lives as long as the request did, never longer.
        expiresAt: Timestamp.fromMillis(
          Math.min(fresh.expiresAt.toMillis(), now() + 5 * 60 * 1000),
        ),
      });
      return true;
    });
    if (!claimed) {
      res
        .status(400)
        .json({ error: 'This sign-in link was already used. Start again from your AI app.' });
      return;
    }
    res.clearCookie(CONSENT_COOKIE, { path: '/' });
    const target = new URL(found.data.redirectUri);
    target.searchParams.set('code', code);
    if (found.data.state !== undefined) target.searchParams.set('state', found.data.state);
    res.status(200).json({ redirect: target.toString() });
  };
}

function page(body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect to Locapush</title>
<link rel="icon" href="favicon.ico">
<style>
body{font:16px/1.5 system-ui,sans-serif;background:#131418;color:#ecebe6;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:420px;padding:32px}
h1{font-size:20px;font-weight:600;margin:0 0 16px}
.muted{color:#9a9890}.error{color:#f08a7a;min-height:24px}
a{color:inherit;text-underline-offset:3px}
code{font-size:14px}
button{font:inherit;font-weight:500;background:#ecebe6;color:#131418;border:0;border-radius:10px;padding:12px 20px;margin-top:8px;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
button:focus-visible,a:focus-visible{outline:2px solid #7fd18b;outline-offset:2px}
</style></head>
<body><main><h1>Connect to Locapush</h1>${body}</main></body></html>`;
}
