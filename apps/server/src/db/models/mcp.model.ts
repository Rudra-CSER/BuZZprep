import { Schema, model, type Types } from 'mongoose';

/**
 * Storage for the MCP connector (Claude and other MCP clients): OAuth clients, pending
 * consent requests, authorization codes, access and refresh tokens, and the user's
 * connections. Codes and tokens are stored as SHA-256 hashes; the raw values are never kept.
 */

/** An OAuth client registered through dynamic client registration (RFC 7591). */
export interface IMcpClient {
  _id: Types.ObjectId;
  clientId: string;
  /** The full client information the MCP SDK works with (redirect URIs, name, secret…). */
  info: Record<string, unknown>;
  createdAt: Date;
}

const mcpClientSchema = new Schema<IMcpClient>(
  {
    clientId: { type: String, required: true },
    info: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
mcpClientSchema.index({ clientId: 1 }, { unique: true });

export const McpClient = model<IMcpClient>('McpClient', mcpClientSchema, 'mcp_clients');

/** An authorization request waiting for the user to allow or deny it on the consent page. */
export interface IMcpAuthRequest {
  _id: Types.ObjectId;
  /** SHA-256 of the id in the consent page's link. */
  requestHash: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scopes: string[];
  resource: string | null;
  expiresAt: Date;
}

const mcpAuthRequestSchema = new Schema<IMcpAuthRequest>({
  requestHash: { type: String, required: true },
  clientId: { type: String, required: true },
  clientName: { type: String, required: true },
  redirectUri: { type: String, required: true },
  codeChallenge: { type: String, required: true },
  state: { type: String, default: null },
  scopes: { type: [String], default: [] },
  resource: { type: String, default: null },
  expiresAt: { type: Date, required: true },
});
mcpAuthRequestSchema.index({ requestHash: 1 }, { unique: true });
mcpAuthRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const McpAuthRequest = model<IMcpAuthRequest>(
  'McpAuthRequest',
  mcpAuthRequestSchema,
  'mcp_auth_requests',
);

/** One app the user allowed (shown under Profile › Connect with Claude, where it can be removed). */
export interface IMcpConnection {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  clientId: string;
  clientName: string;
  scopes: string[];
  lastUsedAt: Date | null;
  createdAt: Date;
}

const mcpConnectionSchema = new Schema<IMcpConnection>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
    clientName: { type: String, required: true },
    scopes: { type: [String], default: [] },
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
mcpConnectionSchema.index({ userId: 1, clientId: 1 }, { unique: true });

export const McpConnection = model<IMcpConnection>(
  'McpConnection',
  mcpConnectionSchema,
  'mcp_connections',
);

/** A one-time authorization code (10 minutes). */
export interface IMcpCode {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  connectionId: Types.ObjectId;
  codeHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource: string | null;
  expiresAt: Date;
}

const mcpCodeSchema = new Schema<IMcpCode>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  connectionId: { type: Schema.Types.ObjectId, required: true },
  codeHash: { type: String, required: true },
  clientId: { type: String, required: true },
  redirectUri: { type: String, required: true },
  codeChallenge: { type: String, required: true },
  scopes: { type: [String], default: [] },
  resource: { type: String, default: null },
  expiresAt: { type: Date, required: true },
});
mcpCodeSchema.index({ codeHash: 1 }, { unique: true });
mcpCodeSchema.index({ userId: 1 });
mcpCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const McpCode = model<IMcpCode>('McpCode', mcpCodeSchema, 'mcp_codes');

export const MCP_TOKEN_KINDS = ['access', 'refresh'] as const;

/** An access token (1 hour) or refresh token (60 days, replaced on every use). */
export interface IMcpToken {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  connectionId: Types.ObjectId;
  kind: (typeof MCP_TOKEN_KINDS)[number];
  tokenHash: string;
  clientId: string;
  scopes: string[];
  resource: string | null;
  expiresAt: Date;
}

const mcpTokenSchema = new Schema<IMcpToken>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  connectionId: { type: Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: MCP_TOKEN_KINDS, required: true },
  tokenHash: { type: String, required: true },
  clientId: { type: String, required: true },
  scopes: { type: [String], default: [] },
  resource: { type: String, default: null },
  expiresAt: { type: Date, required: true },
});
mcpTokenSchema.index({ tokenHash: 1 }, { unique: true });
mcpTokenSchema.index({ userId: 1 });
mcpTokenSchema.index({ connectionId: 1 });
mcpTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const McpToken = model<IMcpToken>('McpToken', mcpTokenSchema, 'mcp_tokens');
