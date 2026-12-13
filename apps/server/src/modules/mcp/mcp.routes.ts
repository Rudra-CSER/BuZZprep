import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {
  OAuthMetadata,
  OAuthProtectedResourceMetadata,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import express, { Router, type RequestHandler } from 'express';
import type { IncomingMessage } from 'node:http';
import { rateLimit } from 'express-rate-limit';
import type { AppContext } from '../../context';
import type { Env } from '../../config/env';
import { notFound } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { parseId } from '../../lib/params';
import { auth, requireAuth } from '../../middleware/auth';
import { APP_VERSION } from '../meta/meta.routes';
import {
  BuzzprepOAuthProvider,
  listConnections,
  type McpCaller,
  MCP_SCOPE,
  removeConnection,
} from './oauth.provider';
import { createBuzzprepMcpServer } from './tools';

type McpLocals = { mcpUserId: McpCaller['userId'] };

/** Where Claude (or another MCP client) connects. */
export function mcpServerUrl(env: Env): string {
  return `${env.mcpBaseUrl}/mcp`;
}

function oauthMetadata(env: Env): OAuthMetadata {
  const base = env.mcpBaseUrl;
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
    revocation_endpoint_auth_methods_supported: [
      'client_secret_post',
      'client_secret_basic',
      'none',
    ],
    scopes_supported: [MCP_SCOPE],
    service_documentation: `${env.appOrigin}/profile`,
  };
}

function resourceMetadata(env: Env): OAuthProtectedResourceMetadata {
  return {
    resource: mcpServerUrl(env),
    authorization_servers: [env.mcpBaseUrl],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'buZZprep',
  };
}

const tooMany = { error: 'too_many_requests', error_description: 'Too many requests' };
const limiter = (limit: number, windowMs = 60_000) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: tooMany,
  });

/**
 * Check the bearer token of an MCP request. A missing or bad token gets 401 with a pointer to
 * the protected-resource metadata, which is how MCP clients find the sign-in.
 */
function requireMcpToken(env: Env, provider: BuzzprepOAuthProvider): RequestHandler {
  const challenge = (error?: string, description?: string) => {
    const parts = [
      `Bearer resource_metadata="${env.mcpBaseUrl}/.well-known/oauth-protected-resource/mcp"`,
    ];
    if (error) parts.push(`error="${error}"`, `error_description="${description ?? ''}"`);
    return parts.join(', ');
  };
  return async (req, res, next) => {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!match) {
      res.set('WWW-Authenticate', challenge());
      res.status(401).json({ error: 'invalid_token', error_description: 'Sign-in required' });
      return;
    }
    try {
      const caller = await provider.verifyCaller(match[1]!);
      if (!caller.scopes.includes(MCP_SCOPE)) {
        res.set('WWW-Authenticate', challenge('insufficient_scope', 'Missing scope'));
        res.status(403).json({ error: 'insufficient_scope' });
        return;
      }
      res.locals.mcpUserId = caller.userId;
      next();
    } catch {
      res.set('WWW-Authenticate', challenge('invalid_token', 'Invalid or expired token'));
      res
        .status(401)
        .json({ error: 'invalid_token', error_description: 'Invalid or expired token' });
    }
  };
}

/**
 * The MCP server and its OAuth endpoints, mounted at the root of the API origin (MCP clients
 * expect /.well-known/* there). Stateless: every POST /mcp gets a fresh server for its user.
 */
export function mcpRootRouter(ctx: AppContext, provider: BuzzprepOAuthProvider): Router {
  const { env } = ctx;
  const r = Router();

  const authServer = metadataHandler(oauthMetadata(env));
  const resource = metadataHandler(resourceMetadata(env));
  r.use('/.well-known/oauth-authorization-server', authServer);
  r.use('/.well-known/oauth-protected-resource/mcp', resource);
  r.use('/.well-known/oauth-protected-resource', resource);

  r.use('/oauth/authorize', authorizationHandler({ provider, rateLimit: { limit: 60 } }));
  r.use('/oauth/token', tokenHandler({ provider, rateLimit: { limit: 60 } }));
  r.use(
    '/oauth/register',
    clientRegistrationHandler({
      clientsStore: provider.clientsStore,
      // Registered clients keep working; access is still tied to the user's allowed connection.
      clientSecretExpirySeconds: 0,
      rateLimit: { windowMs: 60 * 60_000, limit: 20 },
    }),
  );
  r.use('/oauth/revoke', revocationHandler({ provider, rateLimit: { limit: 60 } }));

  r.post(
    '/mcp',
    limiter(240),
    requireMcpToken(env, provider),
    express.json({ limit: '1mb' }),
    async (req, res) => {
      const userId = (res.locals as McpLocals).mcpUserId;
      const server = createBuzzprepMcpServer(ctx, userId, {
        version: APP_VERSION,
        logError: (err) => logger.error({ err }, 'MCP tool failed'),
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      try {
        await server.connect(transport);
        // The app's own `req.auth` (session sign-in) is a different type from the SDK's and is
        // never set on this route: the caller is known from the bearer token instead.
        await transport.handleRequest(req as IncomingMessage, res, req.body);
      } catch (err) {
        logger.error({ err }, 'MCP request failed');
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          });
        }
      }
    },
  );
  // Stateless server: no event stream and no sessions to end.
  const notAllowed: RequestHandler = (_req, res) => {
    res.set('Allow', 'POST');
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
  };
  r.get('/mcp', notAllowed);
  r.delete('/mcp', notAllowed);

  return r;
}

/**
 * /api/v1/mcp — the web app's side: the consent page and the list of connected apps.
 * Signed-in users only, like the rest of the API.
 */
export function mcpApiRouter(ctx: AppContext, provider: BuzzprepOAuthProvider): Router {
  const { env } = ctx;
  const r = Router();
  r.use(requireAuth);

  r.get('/', async (req, res) => {
    res.json({
      enabled: env.mcpEnabled,
      url: env.mcpEnabled ? mcpServerUrl(env) : null,
      connections: await listConnections(auth(req).userId),
    });
  });

  r.get('/requests/:id', async (req, res) => {
    const request = await provider.describeRequest(String(req.params.id));
    if (!request) throw notFound('Connection request');
    res.json({ request });
  });

  r.post('/requests/:id/approve', async (req, res) => {
    const redirectTo = await provider.approveRequest(String(req.params.id), auth(req).userId);
    if (!redirectTo) throw notFound('Connection request');
    res.json({ redirectTo });
  });

  r.post('/requests/:id/deny', async (req, res) => {
    const redirectTo = await provider.denyRequest(String(req.params.id));
    if (!redirectTo) throw notFound('Connection request');
    res.json({ redirectTo });
  });

  r.delete('/connections/:id', async (req, res) => {
    const removed = await removeConnection(auth(req).userId, parseId(req.params.id, 'Connection'));
    if (!removed) throw notFound('Connection');
    res.json({ ok: true });
  });

  return r;
}
