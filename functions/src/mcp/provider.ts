/**
 * The OAuth storage behind the MCP SDK's `mcpAuthRouter` (`docs/mcp-design.md` section 7).
 *
 * The SDK serves the endpoints, checks PKCE and the redirect URI against the registered list; this
 * file stores clients, pending requests and grants in Firestore and decides who gets a token.
 * Every token and code is 32 random bytes handed out once; only its SHA-256 is stored.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { Auth } from 'firebase-admin/auth';
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { PUBLIC_SITE } from '@locapush/shared';
import {
  ACCESS_TOKEN_MS,
  CLIENT_IDLE_MS,
  CLIENT_METADATA_BYTES,
  CLIENT_NAME_CHARS,
  CONSENT_COOKIE,
  GRANT_MAX_MS,
  REFRESH_REUSE_GRACE_MS,
  REFRESH_TOKEN_MS,
  REQUEST_MS,
  isAllowedRedirectUri,
} from './config';

export const CLIENTS = 'mcpClients';
export const REQUESTS = 'mcpRequests';
export const GRANTS = 'mcpGrants';

/** The 20 characters Firestore's `doc()` makes a grant id of. */
const FIRESTORE_AUTO_ID = /^[A-Za-z0-9]{20}$/;

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** What `/mcp` handlers read off `req.auth.extra`. */
export interface McpPerson {
  uid: string;
  email: string;
}

export interface PendingRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  nonceHash: string;
  expiresAt: Timestamp;
  uid?: string;
  email?: string;
  codeHash?: string;
  usedAt?: Timestamp;
}

interface GrantDoc {
  uid: string;
  email: string;
  clientId: string;
  accessHash: string;
  accessExpiresAt: Timestamp;
  refreshHash: string;
  /** The refresh token rotated away last: spared for a short grace, because a client can race itself. */
  prevRefreshHash?: string;
  refreshExpiresAt: Timestamp;
  approvedAt: Timestamp;
  expiresAt: Timestamp;
  lastUsedAt: Timestamp;
  revokedAt?: Timestamp;
}

export class FirestoreOAuthProvider implements OAuthServerProvider {
  constructor(
    private readonly db: Firestore,
    private readonly auth: Pick<Auth, 'getUser'>,
    private readonly now: () => number = Date.now,
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId) => {
        if (clientId === '' || clientId.includes('/')) return undefined;
        const snapshot = await this.db.collection(CLIENTS).doc(clientId).get();
        return snapshot.exists ? (snapshot.get('client') as OAuthClientInformationFull) : undefined;
      },
      registerClient: async (client) => {
        const full = client as OAuthClientInformationFull;
        if (
          JSON.stringify(full).length > CLIENT_METADATA_BYTES ||
          (full.client_name ?? '').length > CLIENT_NAME_CHARS
        ) {
          throw new InvalidClientMetadataError(
            `Client metadata is limited to ${CLIENT_METADATA_BYTES} bytes and client_name to ${CLIENT_NAME_CHARS} characters.`,
          );
        }
        const uris = full.redirect_uris.map(String);
        const refused = uris.find((uri) => !isAllowedRedirectUri(uri));
        if (refused !== undefined) {
          throw new InvalidClientMetadataError(
            `redirect_uri ${refused} is not allowed. Locapush accepts the callbacks of the AI apps it knows and loopback addresses; ask ${PUBLIC_SITE.supportEmail} to add this one.`,
          );
        }
        await this.db
          .collection(CLIENTS)
          .doc(full.client_id)
          .create({
            client: JSON.parse(JSON.stringify(full)) as unknown,
            name: full.client_name ?? '',
            redirectUris: uris,
            createdAt: Timestamp.fromMillis(this.now()),
            expiresAt: Timestamp.fromMillis(this.now() + CLIENT_IDLE_MS),
          });
        return full;
      },
    };
  }

  /** Save the request, tie it to this browser with a cookie, and send the person to consent. */
  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    const id = randomUUID();
    const nonce = newSecret();
    const request: PendingRequest = {
      clientId: client.client_id,
      clientName: client.client_name ?? 'An MCP client',
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      ...(params.state === undefined ? {} : { state: params.state }),
      nonceHash: sha256(nonce),
      expiresAt: Timestamp.fromMillis(this.now() + REQUEST_MS),
    };
    await this.db.collection(REQUESTS).doc(id).create(request);
    res.cookie(CONSENT_COOKIE, `${id}.${nonce}`, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: REQUEST_MS,
      path: '/',
    });
    res.redirect(302, `connect?request=${encodeURIComponent(id)}`);
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    const found = await this.requestByCode(authorizationCode);
    if (found === undefined || found.data.clientId !== client.client_id) {
      throw new InvalidGrantError('Unknown or expired authorization code.');
    }
    return found.data.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    const found = await this.requestByCode(authorizationCode);
    if (found === undefined) throw new InvalidGrantError('Unknown or expired authorization code.');
    return this.db.runTransaction(async (tx) => {
      const fresh = await tx.get(found.ref);
      const data = fresh.data() as PendingRequest | undefined;
      if (
        data === undefined ||
        data.usedAt !== undefined ||
        data.codeHash !== sha256(authorizationCode) ||
        data.clientId !== client.client_id ||
        data.expiresAt.toMillis() <= this.now() ||
        (redirectUri !== undefined && redirectUri !== data.redirectUri) ||
        data.uid === undefined ||
        data.email === undefined
      ) {
        throw new InvalidGrantError('Unknown or expired authorization code.');
      }
      tx.update(found.ref, { usedAt: Timestamp.fromMillis(this.now()) });
      const grantRef = this.db.collection(GRANTS).doc();
      const { tokens, grant } = this.issue(
        data.uid,
        data.email,
        client.client_id,
        this.now(),
        grantRef.id,
      );
      tx.create(grantRef, grant);
      tx.update(this.db.collection(CLIENTS).doc(client.client_id), {
        expiresAt: Timestamp.fromMillis(this.now() + GRANT_MAX_MS + CLIENT_IDLE_MS),
      });
      return tokens;
    });
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
  ): Promise<OAuthTokens> {
    const found = await this.grantBy('refreshHash', refreshToken);
    const refuse = new InvalidGrantError('Sign in to Locapush again.');
    if (found === undefined) {
      await this.revokeOnReuse(client, refreshToken);
      throw refuse;
    }
    const grant = found.data;
    const now = this.now();
    if (
      grant.clientId !== client.client_id ||
      grant.revokedAt !== undefined ||
      grant.refreshExpiresAt.toMillis() <= now ||
      grant.expiresAt.toMillis() <= now
    ) {
      throw refuse;
    }
    // A disabled or deleted Firebase account gets no new tokens (7.3).
    let user: Awaited<ReturnType<Auth['getUser']>>;
    try {
      user = await this.auth.getUser(grant.uid);
    } catch (error) {
      // Any other failure is an outage: the SDK answers 500 and the client retries, keeping the grant.
      if ((error as { code?: unknown }).code === 'auth/user-not-found') throw refuse;
      throw error;
    }
    if (user.disabled || typeof user.email !== 'string' || !user.emailVerified) throw refuse;
    const email = user.email;
    return this.db.runTransaction(async (tx) => {
      const fresh = (await tx.get(found.ref)).data() as GrantDoc | undefined;
      // Rotation: the old refresh token works once. A second use loses the race and is refused.
      if (fresh === undefined || fresh.refreshHash !== sha256(refreshToken) || fresh.revokedAt) {
        throw refuse;
      }
      const { tokens, grant: next } = this.issue(
        grant.uid,
        email,
        grant.clientId,
        now,
        found.ref.id,
      );
      tx.update(found.ref, {
        email,
        accessHash: next.accessHash,
        accessExpiresAt: next.accessExpiresAt,
        refreshHash: next.refreshHash,
        prevRefreshHash: fresh.refreshHash,
        // Never past the grant's absolute end.
        refreshExpiresAt: Timestamp.fromMillis(
          Math.min(next.refreshExpiresAt.toMillis(), grant.expiresAt.toMillis()),
        ),
        lastUsedAt: Timestamp.fromMillis(now),
      });
      return tokens;
    });
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const found = await this.grantBy('accessHash', token);
    const now = this.now();
    if (
      found === undefined ||
      found.data.revokedAt !== undefined ||
      found.data.accessExpiresAt.toMillis() <= now ||
      found.data.expiresAt.toMillis() <= now
    ) {
      throw new InvalidTokenError('The access token is not valid.');
    }
    const person: McpPerson = { uid: found.data.uid, email: found.data.email };
    return {
      token,
      clientId: found.data.clientId,
      scopes: [],
      expiresAt: Math.floor(found.data.accessExpiresAt.toMillis() / 1000),
      extra: { ...person },
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    const found =
      (await this.grantBy('refreshHash', request.token)) ??
      (await this.grantBy('accessHash', request.token));
    // RFC 7009: an unknown token is not an error.
    if (found === undefined || found.data.clientId !== client.client_id) return;
    await found.ref.update({ revokedAt: Timestamp.fromMillis(this.now()) });
  }

  /**
   * OAuth 2.1 section 4.3.1: a refresh token of a grant that is no longer its current one came back,
   * so a copy leaked; end the grant. A refresh token names its grant (`issue`), so every earlier
   * token is recognised, however often a thief rotated. Only the token rotated away last is spared,
   * within the grace period after that rotation: that is the client racing itself with two refreshes.
   */
  private async revokeOnReuse(
    client: OAuthClientInformationFull,
    refreshToken: string,
  ): Promise<void> {
    const grantId = refreshToken.split('.')[0] ?? '';
    if (!FIRESTORE_AUTO_ID.test(grantId)) return;
    const snapshot = await this.db.collection(GRANTS).doc(grantId).get();
    const grant = snapshot.data() as GrantDoc | undefined;
    if (
      grant === undefined ||
      grant.clientId !== client.client_id ||
      grant.revokedAt !== undefined
    ) {
      return;
    }
    const racing =
      grant.prevRefreshHash === sha256(refreshToken) &&
      this.now() - grant.lastUsedAt.toMillis() < REFRESH_REUSE_GRACE_MS;
    if (racing) return;
    await snapshot.ref.update({ revokedAt: Timestamp.fromMillis(this.now()) });
  }

  private issue(
    uid: string,
    email: string,
    clientId: string,
    now: number,
    grantId: string,
  ): { tokens: OAuthTokens; grant: GrantDoc } {
    const access = newSecret();
    // `{grantId}.{secret}`: base64url has no '.', so the grant id is everything before it.
    const refresh = `${grantId}.${newSecret()}`;
    const grant: GrantDoc = {
      uid,
      email,
      clientId,
      accessHash: sha256(access),
      accessExpiresAt: Timestamp.fromMillis(now + ACCESS_TOKEN_MS),
      refreshHash: sha256(refresh),
      refreshExpiresAt: Timestamp.fromMillis(now + REFRESH_TOKEN_MS),
      approvedAt: Timestamp.fromMillis(now),
      expiresAt: Timestamp.fromMillis(now + GRANT_MAX_MS),
      lastUsedAt: Timestamp.fromMillis(now),
    };
    return {
      tokens: {
        access_token: access,
        token_type: 'bearer',
        expires_in: Math.floor(ACCESS_TOKEN_MS / 1000),
        refresh_token: refresh,
      },
      grant,
    };
  }

  private async requestByCode(code: string) {
    const snapshot = await this.db
      .collection(REQUESTS)
      .where('codeHash', '==', sha256(code))
      .limit(1)
      .get();
    const doc = snapshot.docs[0];
    if (doc === undefined) return undefined;
    const data = doc.data() as PendingRequest;
    if (data.usedAt !== undefined || data.expiresAt.toMillis() <= this.now()) return undefined;
    return { ref: doc.ref, data };
  }

  private async grantBy(field: 'accessHash' | 'refreshHash', token: string) {
    const snapshot = await this.db
      .collection(GRANTS)
      .where(field, '==', sha256(token))
      .limit(1)
      .get();
    const doc = snapshot.docs[0];
    return doc === undefined ? undefined : { ref: doc.ref, data: doc.data() as GrantDoc };
  }
}
