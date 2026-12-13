import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import type { AppContext } from './context';
import { logger } from './lib/logger';
import { createMailer } from './lib/mailer';
import { createAiService } from './modules/ai/ai.service';
import { errorHandler } from './middleware/error-handler';
import { securityHeaders } from './middleware/security-headers';
import { mcpRootRouter } from './modules/mcp/mcp.routes';
import { BuzzprepOAuthProvider } from './modules/mcp/oauth.provider';
import { createApiRouter } from './routes';
import { serveWebApp } from './web';

/**
 * The Express application: security headers, request logging, the API, the MCP server and
 * the PWA.
 * `ai` defaults to the providers configured in the environment (tests may pass fakes).
 */
export function createApp(
  input: Omit<AppContext, 'ai' | 'mailer'> & Partial<Pick<AppContext, 'ai' | 'mailer'>>,
): Express {
  const ctx: AppContext = {
    ...input,
    ai: input.ai ?? createAiService(input.env),
    mailer: input.mailer === undefined ? createMailer(input.env) : input.mailer,
  };
  const { env } = ctx;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy);

  app.use(securityHeaders(env));
  if (env.NODE_ENV !== 'test') {
    app.use(
      pinoHttp({
        logger,
        autoLogging: { ignore: (req) => req.url === '/api/health' },
        customLogLevel: (_req, res, err) =>
          err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      }),
    );
  }
  app.use(cookieParser());

  const mcpProvider = new BuzzprepOAuthProvider(env);
  app.use('/api', createApiRouter(ctx, mcpProvider));
  // MCP server and its OAuth endpoints live at the root: clients look for /.well-known there.
  if (env.mcpEnabled) app.use(mcpRootRouter(ctx, mcpProvider));
  if (env.WEB_DIST_DIR) serveWebApp(app, env.WEB_DIST_DIR);

  app.use(errorHandler);
  return app;
}
