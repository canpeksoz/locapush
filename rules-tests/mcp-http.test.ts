/**
 * The MCP connector over HTTP (`functions/src/mcp/app.ts`): OAuth registration, consent, code
 * and refresh exchange, revocation and a tools/list, as a real MCP client walks them.
 *
 * Firestore is the emulator; Google sign-in is a stand-in (`verifyIdToken`, `getUser`), because
 * the subject here is what Locapush does with an identity, not Google's half.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { PUBLIC_SITE } from '@locapush/shared';
import { createMcpApp } from '../functions/src/mcp/app';
import { sha256 } from '../functions/src/mcp/provider';
import { adminDb, assertEmulated } from './publish-harness';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const person = { uid: `mcp-http-${randomBytes(4).toString('hex')}`, email: 'someone@gmail.com' };
let disabled = false;
let lookupDown = false;
let server: Server;
let base: string;

const auth = {
  verifyIdToken: (token: string) =>
    token === 'good-id-token'
      ? Promise.resolve({
          uid: person.uid,
          email: person.email,
          email_verified: true,
          name: 'Someone',
        })
      : Promise.reject(new Error('bad token')),
  getUser: () =>
    lookupDown
      ? Promise.reject(Object.assign(new Error('unavailable'), { code: 'auth/internal-error' }))
      : Promise.resolve({ uid: person.uid, email: person.email, emailVerified: true, disabled }),
};

function form(values: Record<string, string>) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values).toString(),
  };
}

async function rpc(token: string, id: number, method: string, params: unknown = {}) {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
}

beforeAll(async () => {
  assertEmulated();
  // The issuer is the app's own origin, so learn a free port before building the app.
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  base = `http://localhost:${port}`;
  const app = createMcpApp(new URL(base), { db: adminDb(), auth: auth as never });
  // Cloud Functions hands the app a request whose body it already read into `rawBody`; a test
  // header stands in for that size.
  server = createServer((req, res) => {
    const size = req.headers['x-test-raw-bytes'];
    if (typeof size === 'string')
      (req as { rawBody?: Buffer }).rawBody = Buffer.alloc(Number(size));
    app(req, res);
  });
  await new Promise<void>((resolve) => server.listen(port, resolve));
});

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function register(body: Record<string, unknown>) {
  const response = await fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [CALLBACK], client_name: 'Claude', ...body }),
  });
  return {
    status: response.status,
    body: (await response.json()) as {
      client_id: string;
      client_secret_expires_at?: number;
      error?: string;
    },
  };
}

/** Walks /authorize and /approve as the person's browser; returns the one-time code. */
async function approvedCode(clientId: string, challenge: string): Promise<string> {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  const started = await fetch(`${base}/authorize?${query.toString()}`, { redirect: 'manual' });
  const location = started.headers.get('location')!;
  const requestId = new URL(location, `${base}/authorize`).searchParams.get('request')!;
  const approved = await fetch(`${base}/approve`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: started.headers.get('set-cookie')!.split(';')[0]!,
    },
    body: JSON.stringify({ request: requestId, idToken: 'good-id-token' }),
  });
  return new URL(((await approved.json()) as { redirect: string }).redirect).searchParams.get(
    'code',
  )!;
}

function exchange(clientId: string, code: string, verifier: string) {
  return fetch(
    `${base}/token`,
    form({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: CALLBACK,
    }),
  );
}

function refreshWith(clientId: string, refreshToken: string) {
  return fetch(
    `${base}/token`,
    form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
  );
}

async function signIn(clientId: string) {
  const { verifier, challenge } = pkce();
  const response = await exchange(clientId, await approvedCode(clientId, challenge), verifier);
  return (await response.json()) as { access_token: string; refresh_token: string };
}

afterAll(() => {
  server.close();
});

describe('the connector over HTTP', () => {
  let clientId = '';
  let code = '';
  let access = '';
  let refresh = '';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  it('publishes OAuth metadata and refuses /mcp without a token', async () => {
    const meta = await fetch(`${base}/.well-known/oauth-authorization-server`);
    expect(meta.status).toBe(200);
    expect(((await meta.json()) as { registration_endpoint: string }).registration_endpoint).toBe(
      `${base}/register`,
    );
    const bare = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(bare.status).toBe(401);
    expect(bare.headers.get('www-authenticate')).toContain('resource_metadata');
  });

  it('registers only allow-listed redirect URIs', async () => {
    const json = (body: unknown) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const evil = await fetch(
      `${base}/register`,
      json({
        redirect_uris: ['https://evil.example/cb'],
        token_endpoint_auth_method: 'none',
        client_name: 'Evil',
      }),
    );
    expect(evil.status).toBe(400);
    const good = await fetch(
      `${base}/register`,
      json({
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: 'none',
        client_name: 'Claude',
      }),
    );
    expect(good.status).toBe(201);
    clientId = ((await good.json()) as { client_id: string }).client_id;
  });

  it('consents only in the browser that started the request', async () => {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
    });
    const started = await fetch(`${base}/authorize?${query.toString()}`, { redirect: 'manual' });
    expect(started.status).toBe(302);
    const location = started.headers.get('location')!;
    const requestId = new URL(location, `${base}/authorize`).searchParams.get('request')!;
    const cookie = started.headers.get('set-cookie')!.split(';')[0]!;

    const page = await fetch(`${base}/connect?request=${requestId}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    const html = await page.text();
    expect(html).toContain('Claude');
    expect(html).toContain('claude.ai');
    expect(html).toContain(PUBLIC_SITE.privacy);
    expect(html).toContain(PUBLIC_SITE.terms);

    const body = JSON.stringify({ request: requestId, idToken: 'good-id-token' });
    const elsewhere = await fetch(`${base}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(elsewhere.status).toBe(403);
    const forged = await fetch(`${base}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `${cookie.split('.')[0]!}.forged` },
      body,
    });
    expect(forged.status).toBe(403);

    const approved = await fetch(`${base}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body,
    });
    expect(approved.status).toBe(200);
    const redirect = new URL(((await approved.json()) as { redirect: string }).redirect);
    expect(redirect.origin + redirect.pathname).toBe(CALLBACK);
    expect(redirect.searchParams.get('state')).toBe('xyz');
    code = redirect.searchParams.get('code')!;

    const space = await adminDb().doc(`workspaces/mcp-${person.uid}/members/${person.uid}`).get();
    expect(space.get('role')).toBe('owner');

    const again = await fetch(`${base}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body,
    });
    expect(again.status).toBe(400);
  });

  it('trades the code once, and only with the right PKCE verifier', async () => {
    const wrong = await fetch(
      `${base}/token`,
      form({
        grant_type: 'authorization_code',
        code,
        code_verifier: 'x'.repeat(43),
        client_id: clientId,
        redirect_uri: CALLBACK,
      }),
    );
    expect(wrong.status).toBe(400);
    const ok = await fetch(
      `${base}/token`,
      form({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: clientId,
        redirect_uri: CALLBACK,
      }),
    );
    expect(ok.status).toBe(200);
    const tokens = (await ok.json()) as { access_token: string; refresh_token: string };
    access = tokens.access_token;
    refresh = tokens.refresh_token;
    const reused = await fetch(
      `${base}/token`,
      form({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: clientId,
        redirect_uri: CALLBACK,
      }),
    );
    expect(reused.status).toBe(400);

    const grants = await adminDb().collection('mcpGrants').where('uid', '==', person.uid).get();
    expect(JSON.stringify(grants.docs[0]!.data())).not.toContain(access);
  });

  it('introduces itself and lists nine tools a directory can check', async () => {
    const init = await rpc(access, 1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init.status).toBe(200);
    expect(((await init.json()) as { result: unknown }).result).toMatchObject({
      serverInfo: { name: 'locapush', title: 'Locapush', websiteUrl: PUBLIC_SITE.website },
      instructions: expect.stringContaining('over the air') as string,
    });
    const list = await rpc(access, 2, 'tools/list');
    expect(list.status).toBe(200);
    type Tool = { name: string; title?: string; annotations?: Record<string, boolean> };
    const tools = ((await list.json()) as { result: { tools: Tool[] } }).result.tools;
    // Claude's directory needs a title and a hint on every tool; ChatGPT's needs all three hints.
    const hints = tools.map((t) => {
      expect(t.title, t.name).toBeTruthy();
      const { readOnlyHint, destructiveHint, openWorldHint } = t.annotations ?? {};
      return [t.name, readOnlyHint, destructiveHint, openWorldHint];
    });
    expect(hints.sort()).toEqual([
      ['add_languages', false, false, false],
      ['create_app', false, false, false],
      ['get_untranslated', true, false, false],
      ['list_apps', true, false, false],
      ['list_releases', true, false, false],
      ['publish_app', false, true, true],
      ['push_translations', false, true, false],
      ['rollback_app', false, true, true],
      ['sync_strings', false, true, false],
    ]);
  });

  it('refuses a request that carries more than ten messages', async () => {
    const send = (count: number) =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${access}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(
          Array.from({ length: count }, (_unused, id) => ({ jsonrpc: '2.0', id, method: 'ping' })),
        ),
      });
    expect((await send(10)).status).toBe(200);
    expect((await send(11)).status).toBe(400);
  });

  it('sends a browser to the public page and leaves clients alone', async () => {
    const open = (path: string, accept: string) =>
      fetch(`${base}${path}`, { headers: { accept }, redirect: 'manual' });
    for (const path of ['/', '/mcp']) {
      const page = await open(path, 'text/html,application/xhtml+xml,*/*;q=0.8');
      expect(page.status).toBe(302);
      expect(page.headers.get('location')).toBe(PUBLIC_SITE.connectorDocs);
    }
    expect((await open('/mcp', 'text/event-stream')).status).toBe(405);
    expect((await open('/favicon.ico', '*/*')).headers.get('location')).toBe(
      `${PUBLIC_SITE.website}/favicon.ico`,
    );
  });

  it('rotates refresh tokens, refuses a reused one and a disabled account', async () => {
    const first = await fetch(
      `${base}/token`,
      form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId }),
    );
    expect(first.status).toBe(200);
    const next = (await first.json()) as { access_token: string; refresh_token: string };
    const reused = await fetch(
      `${base}/token`,
      form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId }),
    );
    expect(reused.status).toBe(400);
    expect((await rpc(access, 3, 'tools/list')).status).toBe(401);
    access = next.access_token;
    refresh = next.refresh_token;

    disabled = true;
    const refused = await fetch(
      `${base}/token`,
      form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId }),
    );
    expect(refused.status).toBe(400);
    disabled = false;
  });

  it('revokes a grant', async () => {
    const revoked = await fetch(`${base}/revoke`, form({ token: access, client_id: clientId }));
    expect(revoked.status).toBe(200);
    expect((await rpc(access, 4, 'tools/list')).status).toBe(401);
  });
});

describe('what the connector refuses over HTTP', () => {
  it('refuses oversized client metadata and never expires a client secret', async () => {
    expect(
      (await register({ token_endpoint_auth_method: 'none', client_name: 'x'.repeat(101) })).status,
    ).toBe(400);
    // A short name with 5,000 characters of other metadata: still under the 16 KB body limit.
    const bulky = await register({ token_endpoint_auth_method: 'none', scope: 'x'.repeat(5_000) });
    expect(bulky.status).toBe(400);
    expect(bulky.body.error).toBe('invalid_client_metadata');
    const confidential = await register({ token_endpoint_auth_method: 'client_secret_post' });
    expect(confidential.status).toBe(201);
    // 0 is "never" to the SDK's client authentication; its default ends the secret after 30 days.
    expect(confidential.body.client_secret_expires_at).toBe(0);
  });

  it('keeps registering past the SDK default of 20 an hour from one address', async () => {
    // Claude's web and desktop apps register from Anthropic's servers: one address for everyone.
    const responses = await Promise.all(
      Array.from({ length: 21 }, () => register({ token_endpoint_auth_method: 'none' })),
    );
    expect(responses.map((response) => response.status).filter((status) => status !== 201)).toEqual(
      [],
    );
  });

  it('trades a code only for the client that asked for it', async () => {
    const asked = (await register({ token_endpoint_auth_method: 'none' })).body.client_id;
    const other = (await register({ token_endpoint_auth_method: 'none' })).body.client_id;
    const { verifier, challenge } = pkce();
    const code = await approvedCode(asked, challenge);
    expect((await exchange(other, code, verifier)).status).toBe(400);
    expect((await exchange(asked, code, verifier)).status).toBe(200);
  });

  it('keeps the grant when the account lookup fails for a moment', async () => {
    const clientId = (await register({ token_endpoint_auth_method: 'none' })).body.client_id;
    const tokens = await signIn(clientId);
    lookupDown = true;
    const outage = await refreshWith(clientId, tokens.refresh_token);
    lookupDown = false;
    expect(outage.status).toBe(500);
    expect((await refreshWith(clientId, tokens.refresh_token)).status).toBe(200);
  });

  it('spares the token rotated away last for 60 seconds, then ends the grant on it', async () => {
    type Tokens = { access_token: string; refresh_token: string };
    const clientId = (await register({ token_endpoint_auth_method: 'none' })).body.client_id;
    const first = await signIn(clientId);
    const rotated = (await (await refreshWith(clientId, first.refresh_token)).json()) as Tokens;
    // Within the grace period a second use is the client racing itself: refused, grant kept.
    expect((await refreshWith(clientId, first.refresh_token)).status).toBe(400);
    expect((await rpc(rotated.access_token, 10, 'tools/list')).status).toBe(200);

    const grant = (
      await adminDb()
        .collection('mcpGrants')
        .where('accessHash', '==', sha256(rotated.access_token))
        .get()
    ).docs[0]!;
    await grant.ref.update({ lastUsedAt: Timestamp.fromMillis(Date.now() - 2 * 60_000) });
    expect((await refreshWith(clientId, first.refresh_token)).status).toBe(400);
    expect((await refreshWith(clientId, rotated.refresh_token)).status).toBe(400);
    expect((await rpc(rotated.access_token, 11, 'tools/list')).status).toBe(401);
  });

  it('ends the grant at once when an older refresh token comes back, for its own client only', async () => {
    type Tokens = { access_token: string; refresh_token: string };
    const clientId = (await register({ token_endpoint_auth_method: 'none' })).body.client_id;
    const otherId = (await register({ token_endpoint_auth_method: 'none' })).body.client_id;
    const stolen = await signIn(clientId);
    // A thief who rotates often keeps the last refresh recent; the stolen token is two rotations old.
    const once = (await (await refreshWith(clientId, stolen.refresh_token)).json()) as Tokens;
    const twice = (await (await refreshWith(clientId, once.refresh_token)).json()) as Tokens;
    // Another client cannot end a grant that is not its own.
    expect((await refreshWith(otherId, stolen.refresh_token)).status).toBe(400);
    expect((await rpc(twice.access_token, 12, 'tools/list')).status).toBe(200);

    expect((await refreshWith(clientId, stolen.refresh_token)).status).toBe(400);
    expect((await refreshWith(clientId, twice.refresh_token)).status).toBe(400);
    expect((await rpc(twice.access_token, 13, 'tools/list')).status).toBe(401);
  });

  it('refuses bodies over the limit as Cloud Functions delivers them', async () => {
    const approve = await fetch(`${base}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-raw-bytes': String(20 * 1024) },
      body: '{}',
    });
    expect(approve.status).toBe(413);
    const mcp = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-raw-bytes': String(3 * 1024 * 1024) },
      body: '{}',
    });
    expect(mcp.status).toBe(413);
    // 1 MB is over the OAuth limit but inside the 2 MB /mcp one: it reaches the bearer check.
    const allowed = await fetch(`${base}/mcp/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-raw-bytes': String(1024 * 1024) },
      body: '{}',
    });
    expect(allowed.status).toBe(401);
  });

  it('keeps a malformed body a 400, not a server error', async () => {
    const malformed = await fetch(`${base}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(malformed.status).toBe(400);
  });
});
