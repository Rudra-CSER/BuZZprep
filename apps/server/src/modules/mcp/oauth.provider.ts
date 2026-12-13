import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Response } from 'express';
import type { Types } from 'mongoose';
import type { Env } from '../../config/env';
import {
  McpAuthRequest,
  McpClient,
  McpCode,
  McpConnection,
  McpToken,
  User,
  type IMcpAuthRequest,
  type IMcpClient,
  type IMcpCode,
  type IMcpConnection,
  type IMcpToken,
} from '../../db/models';
import { randomToken, sha256 } from '../../lib/crypto';

/** The one scope: read and change your buZZprep plan, routine, sessions and reminders. */
export const MCP_SCOPE = 'buzzprep';

const REQUEST_TTL_MS = 15 * 60_000;
const CODE_TTL_MS = 10 * 60_000;
const ACCESS_TTL_SECONDS = 60 * 60;
const REFRESH_TTL_MS = 60 * 24 * 3600_000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Who the bearer of a valid access token is, for the MCP tools. */
export interface McpCaller {
  userId: Types.ObjectId;
  connectionId: Types.ObjectId;
  clientId: string;
}

/**
 * The OAuth 2.1 authorization server behind "Connect with Claude", in the shape the MCP SDK's
 * handlers expect. Sign-in and consent happen in the web app (the session cookie lives there):
 * `authorize` stores the request and sends the browser to /connect/authorize, and the
 * consent page calls `approveRequest` or `denyRequest`. Codes and tokens are random strings,
 * stored only as SHA-256 hashes.
 */
export class BuzzprepOAuthProvider implements OAuthServerProvider {
  constructor(private readonly env: Env) {}

  readonly clientsStore: OAuthRegisteredClientsStore = {
    getClient: async (clientId: string) => {
      if (typeof clientId !== 'string' || clientId.length > 200) return undefined;
      const doc = await McpClient.findOne({ clientId }).lean<IMcpClient>();
      return doc ? (doc.info as unknown as OAuthClientInformationFull) : undefined;
    },
    registerClient: async (client) => {
      const info = client as OAuthClientInformationFull;
      if (!info.client_id) throw new InvalidClientMetadataError('Missing client_id');
      for (const uri of info.redirect_uris) this.checkRedirectUri(String(uri));
      const name = (info.client_name ?? '').trim().slice(0, 80);
      const stored: OAuthClientInformationFull = { ...info, client_name: name || undefined };
      await McpClient.create({ clientId: info.client_id, info: stored });
      return stored;
    },
  };

  /** Only https addresses on the allowed hosts (MCP_REDIRECT_HOSTS) may receive codes. */
  private checkRedirectUri(uri: string) {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      throw new InvalidClientMetadataError('redirect_uris must be valid URLs');
    }
    const host = url.hostname.toLowerCase();
    const allowed = this.env.mcpRedirectHosts.some((h) => host === h || host.endsWith(`.${h}`));
    const loopback = LOOPBACK_HOSTS.has(host);
    if (!allowed || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
      throw new InvalidClientMetadataError(
        `This server only sends sign-ins back to: ${this.env.mcpRedirectHosts.join(', ')}`,
      );
    }
    if (url.hash) throw new InvalidClientMetadataError('redirect_uris must not have a fragment');
  }

  /** Store the request and send the browser to the consent page in the web app. */
  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    const id = randomToken(24);
    await McpAuthRequest.create({
      requestHash: sha256(id),
      clientId: client.client_id,
      clientName: client.client_name?.trim() || 'An MCP app',
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state ?? null,
      scopes: [MCP_SCOPE],
      resource: params.resource?.href ?? null,
      expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
    });
    const consent = new URL('/connect/authorize', this.env.appOrigin);
    consent.searchParams.set('request', id);
    res.redirect(302, consent.href);
  }

  /** What the consent page shows: who asks, and where it sends you back. */
  async describeRequest(id: string) {
    const request = await findRequest(id);
    if (!request) return null;
    return {
      clientName: request.clientName,
      redirectHost: new URL(request.redirectUri).host,
      expiresAt: request.expiresAt.toISOString(),
    };
  }

  /** The user allowed access: record the connection, issue a code, return the redirect. */
  async approveRequest(id: string, userId: Types.ObjectId): Promise<string | null> {
    const request = await McpAuthRequest.findOneAndDelete({
      requestHash: sha256(id),
      expiresAt: { $gt: new Date() },
    }).lean<IMcpAuthRequest>();
    if (!request) return null;
    const connection = await McpConnection.findOneAndUpdate(
      { userId, clientId: request.clientId },
      {
        $set: { clientName: request.clientName, scopes: request.scopes },
        $setOnInsert: { userId, clientId: request.clientId },
      },
      { upsert: true, returnDocument: 'after' },
    ).lean<IMcpConnection>();
    if (!connection) return null;
    const code = randomToken(32);
    await McpCode.create({
      userId,
      connectionId: connection._id,
      codeHash: sha256(code),
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      scopes: request.scopes,
      resource: request.resource,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    });
    const target = new URL(request.redirectUri);
    target.searchParams.set('code', code);
    if (request.state) target.searchParams.set('state', request.state);
    return target.href;
  }

  /** The user said no: forget the request and tell the app. */
  async denyRequest(id: string): Promise<string | null> {
    const request = await McpAuthRequest.findOneAndDelete({
      requestHash: sha256(id),
    }).lean<IMcpAuthRequest>();
    if (!request) return null;
    const target = new URL(request.redirectUri);
    target.searchParams.set('error', 'access_denied');
    target.searchParams.set('error_description', 'The user did not allow access');
    if (request.state) target.searchParams.set('state', request.state);
    return target.href;
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    const code = await McpCode.findOne({
      codeHash: sha256(authorizationCode),
      clientId: client.client_id,
      expiresAt: { $gt: new Date() },
    }).lean<IMcpCode>();
    if (!code) throw new InvalidGrantError('Invalid or expired authorization code');
    return code.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    // Single use: the code is deleted as it is read, so a replay finds nothing.
    const code = await McpCode.findOneAndDelete({
      codeHash: sha256(authorizationCode),
      clientId: client.client_id,
      expiresAt: { $gt: new Date() },
    }).lean<IMcpCode>();
    if (!code) throw new InvalidGrantError('Invalid or expired authorization code');
    if (redirectUri !== undefined && redirectUri !== code.redirectUri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request');
    }
    const connection = await McpConnection.exists({ _id: code.connectionId });
    if (!connection) throw new InvalidGrantError('This connection was removed');
    return this.issueTokens(code);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
  ): Promise<OAuthTokens> {
    // Rotation: the refresh token is used up, and a new pair is issued.
    const token = await McpToken.findOneAndDelete({
      tokenHash: sha256(refreshToken),
      kind: 'refresh',
      clientId: client.client_id,
      expiresAt: { $gt: new Date() },
    }).lean<IMcpToken>();
    if (!token) throw new InvalidGrantError('Invalid or expired refresh token');
    const connection = await McpConnection.exists({ _id: token.connectionId });
    if (!connection) throw new InvalidGrantError('This connection was removed');
    return this.issueTokens(token);
  }

  private async issueTokens(
    grant: Pick<IMcpCode, 'userId' | 'connectionId' | 'clientId' | 'scopes' | 'resource'>,
  ): Promise<OAuthTokens> {
    const access = randomToken(32);
    const refresh = randomToken(32);
    const now = Date.now();
    const common = {
      userId: grant.userId,
      connectionId: grant.connectionId,
      clientId: grant.clientId,
      scopes: grant.scopes,
      resource: grant.resource,
    };
    await McpToken.insertMany([
      {
        ...common,
        kind: 'access',
        tokenHash: sha256(access),
        expiresAt: new Date(now + ACCESS_TTL_SECONDS * 1000),
      },
      {
        ...common,
        kind: 'refresh',
        tokenHash: sha256(refresh),
        expiresAt: new Date(now + REFRESH_TTL_MS),
      },
    ]);
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_SECONDS,
      refresh_token: refresh,
      scope: grant.scopes.join(' '),
    };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const caller = await this.verifyCaller(token);
    return {
      token,
      clientId: caller.clientId,
      scopes: caller.scopes,
      expiresAt: caller.expiresAt,
      extra: { userId: caller.userId.toHexString() },
    };
  }

  /** Look up a bearer token; throws InvalidTokenError (→ 401) when it isn't valid. */
  async verifyCaller(token: string): Promise<McpCaller & { scopes: string[]; expiresAt: number }> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) {
      throw new InvalidTokenError('Invalid access token');
    }
    const found = await McpToken.findOne({
      tokenHash: sha256(token),
      kind: 'access',
      expiresAt: { $gt: new Date() },
    }).lean<IMcpToken>();
    if (!found) throw new InvalidTokenError('Invalid or expired access token');
    const [connection, user] = await Promise.all([
      McpConnection.findOneAndUpdate(
        { _id: found.connectionId },
        { $set: { lastUsedAt: new Date() } },
      ).lean<IMcpConnection>(),
      User.exists({ _id: found.userId }),
    ]);
    if (!connection || !user) throw new InvalidTokenError('This connection was removed');
    return {
      userId: found.userId,
      connectionId: found.connectionId,
      clientId: found.clientId,
      scopes: found.scopes,
      expiresAt: Math.floor(found.expiresAt.getTime() / 1000),
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    await McpToken.deleteOne({ tokenHash: sha256(request.token), clientId: client.client_id });
  }
}

async function findRequest(id: string) {
  if (typeof id !== 'string' || id.length < 20 || id.length > 100) return null;
  return McpAuthRequest.findOne({
    requestHash: sha256(id),
    expiresAt: { $gt: new Date() },
  }).lean<IMcpAuthRequest>();
}

/** Remove a connection with its codes and tokens: the app has to ask again. */
export async function removeConnection(userId: Types.ObjectId, connectionId: Types.ObjectId) {
  const removed = await McpConnection.findOneAndDelete({ _id: connectionId, userId });
  if (!removed) return false;
  await Promise.all([
    McpToken.deleteMany({ userId, connectionId }),
    McpCode.deleteMany({ userId, connectionId }),
  ]);
  return true;
}

/** After a password change or reset: every connected app has to be allowed again. */
export async function removeAllConnections(userId: Types.ObjectId) {
  await Promise.all([
    McpConnection.deleteMany({ userId }),
    McpToken.deleteMany({ userId }),
    McpCode.deleteMany({ userId }),
  ]);
}

export async function listConnections(userId: Types.ObjectId) {
  const docs = await McpConnection.find({ userId })
    .sort({ createdAt: -1 })
    .lean<IMcpConnection[]>();
  return docs.map((c) => ({
    id: c._id.toHexString(),
    clientName: c.clientName,
    createdAt: c.createdAt.toISOString(),
    lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
  }));
}
