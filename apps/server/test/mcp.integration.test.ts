import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { ensureIndexes } from '../src/db/connection';
import { CLIENT_HEADERS as H, FakePushSender, ManualNotificationService, testEnv } from './helpers';

/**
 * The whole "Connect with Claude" flow against a real MongoDB: client registration, consent,
 * code exchange with PKCE, tool calls, refresh-token rotation and disconnecting.
 * Run with:  MONGODB_TEST_URI=mongodb://127.0.0.1:27017/buzzprep_test npm test -w @buzzprep/server
 */
const MONGO = process.env.MONGODB_TEST_URI;
const BASE = 'https://prep-api.example.com';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const MCP_HEADERS = { Accept: 'application/json, text/event-stream' };

const b64url = (buf: Buffer) => buf.toString('base64url');

describe.skipIf(!MONGO)('MCP connection (MongoDB)', () => {
  const env = testEnv({ MCP_PUBLIC_URL: BASE });
  const notifications = new ManualNotificationService(env, new FakePushSender());
  const app = createApp({ env, notifications, mailer: null });
  const ada = request.agent(app);
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  let clientId = '';
  let accessToken = '';
  let refreshToken = '';
  let rpcId = 0;

  const rpc = (token: string, method: string, params: Record<string, unknown> = {}) =>
    request(app)
      .post('/mcp')
      .set(MCP_HEADERS)
      .set('Authorization', `Bearer ${token}`)
      .send({ jsonrpc: '2.0', id: ++rpcId, method, params });

  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await rpc(accessToken, 'tools/call', { name, arguments: args }).expect(200);
    const result = res.body.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: Boolean(result.isError), text: result.content.map((c) => c.text).join('') };
  };

  beforeAll(async () => {
    await mongoose.connect(MONGO!);
    await mongoose.connection.dropDatabase();
    await ensureIndexes();
    await ada
      .post('/api/v1/auth/register')
      .set(H)
      .send({
        email: 'ada@example.com',
        password: 'correct horse battery',
        displayName: 'Ada',
        timezone: 'Asia/Kolkata',
      })
      .expect(201);
  });

  afterAll(async () => {
    notifications.stop();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('registers Claude as a client', async () => {
    const res = await request(app)
      .post('/oauth/register')
      .send({
        client_name: 'Claude',
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      })
      .expect(201);
    clientId = res.body.client_id;
    expect(clientId).toBeTruthy();
  });

  it('sends the user to the consent page, then back to Claude with a code', async () => {
    const authorize = await request(app)
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'state-123',
        scope: 'buzzprep',
        resource: `${BASE}/mcp`,
      })
      .expect(302);
    const consent = new URL(authorize.headers.location!);
    expect(consent.pathname).toBe('/connect/authorize');
    const requestId = consent.searchParams.get('request')!;

    // Not signed in: the consent API refuses.
    await request(app).get(`/api/v1/mcp/requests/${requestId}`).set(H).expect(401);

    const described = await ada.get(`/api/v1/mcp/requests/${requestId}`).set(H).expect(200);
    expect(described.body.request).toMatchObject({
      clientName: 'Claude',
      redirectHost: 'claude.ai',
    });

    const approved = await ada.post(`/api/v1/mcp/requests/${requestId}/approve`).set(H).expect(200);
    const back = new URL(approved.body.redirectTo);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('state-123');
    const code = back.searchParams.get('code')!;

    // The request can't be approved twice.
    await ada.post(`/api/v1/mcp/requests/${requestId}/approve`).set(H).expect(404);

    // A wrong verifier is refused, and so is the code once it has been tried.
    const exchange = (codeVerifier: string) =>
      request(app).post('/oauth/token').type('form').send({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        client_id: clientId,
        redirect_uri: REDIRECT,
      });
    await exchange(b64url(randomBytes(32))).expect(400);
    const tokens = await exchange(verifier).expect(200);
    expect(tokens.body).toMatchObject({ token_type: 'Bearer', scope: 'buzzprep' });
    accessToken = tokens.body.access_token;
    refreshToken = tokens.body.refresh_token;
    expect(accessToken).toBeTruthy();
    expect(refreshToken).toBeTruthy();
    await exchange(verifier).expect(400);
  });

  it('answers MCP requests for the signed-in user', async () => {
    const init = await rpc(accessToken, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    }).expect(200);
    expect(init.body.result.serverInfo.name).toBeTruthy();

    const list = await rpc(accessToken, 'tools/list').expect(200);
    expect(list.body.result.tools.length).toBeGreaterThan(20);

    const overview = await callTool('get_overview');
    expect(overview.isError, overview.text).toBe(false);
    expect(overview.text).toContain('Asia/Kolkata');
  });

  it('changes buZZprep data through tools, and reports bad input as a tool error', async () => {
    const added = await callTool('add_reminder', {
      kind: 'custom',
      anchor: 'time',
      time: '21:30',
      recurrence: { freq: 'once', date: '2030-01-15' },
      title: 'Call the recruiter',
    });
    expect(added.isError, added.text).toBe(false);

    const reminders = await ada.get('/api/v1/reminders').set(H).expect(200);
    expect(JSON.stringify(reminders.body)).toContain('Call the recruiter');

    const bad = await callTool('add_reminder', { kind: 'custom', anchor: 'time' });
    expect(bad.isError).toBe(true);
  });

  it('rotates the refresh token', async () => {
    const refresh = (token: string) =>
      request(app).post('/oauth/token').type('form').send({
        grant_type: 'refresh_token',
        refresh_token: token,
        client_id: clientId,
      });
    const next = await refresh(refreshToken).expect(200);
    await refresh(refreshToken).expect(400);
    accessToken = next.body.access_token;
    refreshToken = next.body.refresh_token;
    await rpc(accessToken, 'tools/list').expect(200);
  });

  it('lists the connection in Settings and cuts access when disconnected', async () => {
    const info = await ada.get('/api/v1/mcp').set(H).expect(200);
    expect(info.body).toMatchObject({ enabled: true, url: `${BASE}/mcp` });
    expect(info.body.connections).toHaveLength(1);
    const connectionId = info.body.connections[0].id ?? info.body.connections[0]._id;

    await ada.delete(`/api/v1/mcp/connections/${connectionId}`).set(H).expect(200);
    await rpc(accessToken, 'tools/list').expect(401);
    await request(app)
      .post('/oauth/token')
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId })
      .expect(400);
    const after = await ada.get('/api/v1/mcp').set(H).expect(200);
    expect(after.body.connections).toHaveLength(0);
  });
});
