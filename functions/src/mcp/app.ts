/**
 * The connector's HTTP app: OAuth (the SDK's router over `FirestoreOAuthProvider`), the consent page
 * and the stateless MCP endpoint (`docs/mcp-design.md` sections 5 to 8).
 *
 * Loaded on the `mcp` function's first request (`./index`), never at module load: esbuild gives this
 * file and what only it imports their own chunk (`functions/build.mjs`), so the MCP SDK, express and
 * zod do not slow every other function's cold start.
 */
import express from 'express';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  mcpAuthRouter,
  getOAuthProtectedResourceMetadataUrl,
} from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { PUBLIC_SITE } from '@locapush/shared';
import { version } from '../../package.json';
import { BUNDLES_BUCKET } from '../publish/callables';
import { bundleBucketName } from '../publish/store';
import { MCP_BATCH_MAX, MCP_BODY_BYTES, OAUTH_BODY_BYTES, OAUTH_RATE_LIMITS } from './config';
import { approveHandler, connectPage } from './consent';
import { MCP_WEB_API_KEY } from './params';
import { FirestoreOAuthProvider, type McpPerson } from './provider';
import { registerTools } from './tools';

/** Read by clients that search tools by topic, and shown to the agent once per session. */
const INSTRUCTIONS =
  'Locapush keeps the text of a mobile app in one place and delivers it over the air. These tools localize a Flutter or iOS app, add languages, find missing or outdated translations, publish new text without an app store release, and roll a release back. The translations come from the assistant or the user; Locapush runs no translation model for these tools. Published text is readable at a public URL.';

/** Firestore and Auth, injectable so the HTTP tests can stand in for Google sign-in. */
export interface McpServices {
  db: Firestore;
  auth: Pick<Auth, 'getUser' | 'verifyIdToken'>;
}

export function createMcpApp(
  issuer: URL,
  services: McpServices = { db: getFirestore(), auth: getAuth() },
): express.Express {
  const { db, auth } = services;
  const provider = new FirestoreOAuthProvider(db, auth);
  const projectId = process.env.GCLOUD_PROJECT ?? '';
  const mcpUrl = new URL('mcp', `${issuer.href.replace(/\/$/, '')}/`);

  const app = express();
  // Cloud Run sits one proxy in front; the registration rate limit keys off the client address.
  app.set('trust proxy', 1);
  // Cloud Functions has read and parsed the body before this app runs, so the `express.json`
  // limits below never fire there; `rawBody` is what it read.
  app.use((req, res, next) => {
    const size = (req as { rawBody?: Buffer }).rawBody?.length ?? 0;
    // The same paths `app.post('/mcp')` serves: Express routing ignores case and a trailing slash.
    if (size > (/^\/mcp\/?$/i.test(req.path) ? MCP_BODY_BYTES : OAUTH_BODY_BYTES)) {
      res.status(413).end();
      return;
    }
    next();
  });
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: issuer,
      resourceServerUrl: mcpUrl,
      resourceName: 'Locapush',
      // The SDK's default ends a confidential client's secret after 30 days, inside a 90-day grant.
      clientRegistrationOptions: {
        clientSecretExpirySeconds: 0,
        rateLimit: OAUTH_RATE_LIMITS.register,
      },
      tokenOptions: { rateLimit: OAUTH_RATE_LIMITS.token },
      revocationOptions: { rateLimit: OAUTH_RATE_LIMITS.revoke },
    }),
  );
  app.get(
    '/connect',
    connectPage(db, () => ({
      apiKey: MCP_WEB_API_KEY.value(),
      authDomain: `${projectId}.firebaseapp.com`,
      projectId,
    })),
  );
  app.post('/approve', express.json({ limit: '16kb' }), approveHandler(db, auth));
  // Clients show the icon of the connector's own host.
  app.get('/favicon.ico', (_req, res) => {
    res.redirect(301, `${PUBLIC_SITE.website}/favicon.ico`);
  });
  // Someone who opens the connector's address in a browser wants to know what it is.
  app.get(['/', '/mcp'], (req, res, next) => {
    if (req.accepts(['json', 'html']) === 'html') res.redirect(302, PUBLIC_SITE.connectorDocs);
    else next();
  });

  const bearer = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });
  app.post('/mcp', express.json({ limit: '2mb' }), bearer, async (req, res) => {
    const person = req.auth?.extra as McpPerson | undefined;
    if (person === undefined) {
      res.status(401).end();
      return;
    }
    if (Array.isArray(req.body) && req.body.length > MCP_BATCH_MAX) {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32600, message: `At most ${MCP_BATCH_MAX} messages per request` },
        id: null,
      });
      return;
    }
    // Stateless: a server and transport per request, so any instance can answer any call. No
    // `sessionIdGenerator` is what makes the transport stateless.
    const server = new McpServer(
      {
        name: 'locapush',
        title: 'Locapush',
        version,
        websiteUrl: PUBLIC_SITE.website,
        icons: [
          {
            src: `${PUBLIC_SITE.website}/locapush-icon.png`,
            mimeType: 'image/png',
            sizes: ['192x192'],
          },
        ],
      },
      { instructions: INSTRUCTIONS },
    );
    registerTools(
      server,
      {
        db,
        publishDeps: () => ({
          db,
          bucket: getStorage().bucket(bundleBucketName(BUNDLES_BUCKET.value())),
          now: () => new Date(),
        }),
        bundleBaseUrl: () =>
          `https://storage.googleapis.com/${bundleBucketName(BUNDLES_BUCKET.value())}`,
        now: () => new Date(),
      },
      person,
    );
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  // Stateless mode has no session to stream to or delete.
  app.all('/mcp', (_req, res) => {
    res.status(405).set('Allow', 'POST').end();
  });
  // Last: an unexpected error is logged here and the client gets no stack trace.
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      // Mid-response only Express's own handler can end it: it closes the connection.
      if (res.headersSent) {
        next(error);
        return;
      }
      // A body parser's own refusal (malformed JSON, an unsupported encoding) stays a 4xx.
      const status = (error as { status?: unknown }).status;
      if (typeof status === 'number' && status >= 400 && status < 500) {
        res.status(status).json({ error: 'invalid_request' });
        return;
      }
      console.error('mcp request failed', error);
      res.status(500).json({ error: 'server_error' });
    },
  );
  return app;
}
