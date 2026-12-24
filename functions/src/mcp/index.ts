/**
 * The Locapush MCP connector as one HTTPS function (`docs/mcp-design.md` section 5).
 *
 * Served from its own Cloud Run URL, not through Hosting: a Hosting rewrite times out at 60 s,
 * which a large publish can pass, and one origin keeps the consent cookie working.
 *
 * Every function in this codebase loads this file at cold start, so it stays light: the app, the
 * MCP SDK, express and zod load on the connector's first request (`./app`).
 */
import type { Express } from 'express';
import { onRequest } from 'firebase-functions/https';
import { FUNCTION_REGION } from '../region';
import { MCP_ISSUER_URL } from './params';

let built: Promise<Express> | undefined;

export const mcp = onRequest(
  {
    region: FUNCTION_REGION,
    memory: '1GiB',
    timeoutSeconds: 540,
    maxInstances: 10,
    invoker: 'public',
  },
  async (req, res) => {
    const issuer = MCP_ISSUER_URL.value().trim();
    if (issuer === '') {
      res.status(503).send('MCP_ISSUER_URL is not set. See docs/SELF-HOSTING.md, step 5.');
      return;
    }
    let app: Express;
    try {
      built ??= import('./app').then(({ createMcpApp }) => createMcpApp(new URL(issuer)));
      app = await built;
    } catch (error) {
      // Not kept: the next request tries again.
      built = undefined;
      console.error('mcp app failed to load', error);
      res.status(500).json({ error: 'server_error' });
      return;
    }
    app(req, res);
  },
);
