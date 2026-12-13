import {
  activityUpdateSchema,
  isPushServiceEndpoint,
  milestonePatchSchema,
  planPatchSchema,
  reminderPatchSchema,
  reminderProblems,
} from '@buzzprep/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadEnv } from '../src/config/env';
import type { AppContext } from '../src/context';
import { createBuzzprepMcpServer } from '../src/modules/mcp/tools';
import { FakePushSender, ManualNotificationService, testEnv } from './helpers';

// These tests never touch MongoDB; fail fast if something tries to.
mongoose.set('bufferCommands', false);

describe('MCP server', () => {
  const env = testEnv({ MCP_PUBLIC_URL: 'https://prep-api.example.com' });
  const notifications = new ManualNotificationService(env, new FakePushSender());
  const app = createApp({ env, notifications, mailer: null });

  it('publishes OAuth metadata for MCP clients', async () => {
    const as = await request(app).get('/.well-known/oauth-authorization-server').expect(200);
    expect(as.body).toMatchObject({
      issuer: 'https://prep-api.example.com',
      authorization_endpoint: 'https://prep-api.example.com/oauth/authorize',
      token_endpoint: 'https://prep-api.example.com/oauth/token',
      registration_endpoint: 'https://prep-api.example.com/oauth/register',
      code_challenge_methods_supported: ['S256'],
    });
    const pr = await request(app).get('/.well-known/oauth-protected-resource/mcp').expect(200);
    expect(pr.body).toMatchObject({
      resource: 'https://prep-api.example.com/mcp',
      authorization_servers: ['https://prep-api.example.com'],
    });
  });

  it('asks for sign-in when /mcp is called without a token', async () => {
    const res = await request(app)
      .post('/mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);
    expect(res.headers['www-authenticate']).toContain(
      'resource_metadata="https://prep-api.example.com/.well-known/oauth-protected-resource/mcp"',
    );
    await request(app).get('/mcp').expect(405);
  });

  it('refuses registration with a redirect address outside the allowed hosts', async () => {
    // Fails before any database access: the redirect check comes first.
    const res = await request(app)
      .post('/oauth/register')
      .send({ client_name: 'Evil', redirect_uris: ['https://evil.example/callback'] })
      .expect(400);
    expect(res.body.error).toBe('invalid_client_metadata');
  });

  it('can be switched off', async () => {
    const off = createApp({
      env: testEnv({ MCP_SERVER: 'off' }),
      notifications,
      mailer: null,
    });
    await request(off).get('/.well-known/oauth-authorization-server').expect(404);
  });

  it('lists its tools with input schemas', async () => {
    const ctx = { env, notifications } as unknown as AppContext;
    const server = createBuzzprepMcpServer(ctx, new Types.ObjectId(), {
      version: 'test',
      logError: () => {},
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'get_overview',
        'get_agenda',
        'add_activity',
        'update_activity',
        'move_session',
        'set_day_mode',
        'set_study_plan',
        'add_reminder',
        'update_milestone',
      ]),
    );
    const add = tools.find((t) => t.name === 'add_activity')!;
    expect(add.inputSchema.required).toEqual(
      expect.arrayContaining(['title', 'category', 'startTime', 'durationMinutes', 'recurrence']),
    );
    expect(tools.find((t) => t.name === 'remove_activity')!.annotations?.destructiveHint).toBe(
      true,
    );
    expect(client.getInstructions()).toContain('YYYY-MM-DD');

    // Bad input comes back as a tool error, not a crash.
    const bad = await client.callTool({ name: 'get_agenda', arguments: { from: 'x', to: 'y' } });
    expect(bad.isError).toBe(true);
    await client.close();
  });
});

describe('MCP settings', () => {
  it('defaults the MCP address to the app address and checks MCP_PUBLIC_URL', () => {
    const env = loadEnv({ PUBLIC_APP_URL: 'https://prep.example.com' });
    expect(env.mcpEnabled).toBe(true);
    expect(env.mcpBaseUrl).toBe('https://prep.example.com');
    expect(env.mcpRedirectHosts).toEqual(['claude.ai', 'claude.com']);
    expect(() =>
      loadEnv({
        PUBLIC_APP_URL: 'https://prep.example.com',
        MCP_PUBLIC_URL: 'http://api.example.com',
      }),
    ).toThrow();
  });
});

describe('partial updates keep fields that are not sent', () => {
  it('plan, milestone, activity and reminder patches add no defaults', () => {
    expect(planPatchSchema.parse({ title: 'New title' })).toEqual({ title: 'New title' });
    expect(milestonePatchSchema.parse({ title: 'Mock' })).toEqual({ title: 'Mock' });
    expect(activityUpdateSchema.parse({ startTime: '07:00' })).toEqual({ startTime: '07:00' });
    expect(reminderPatchSchema.parse({ title: 'Water' })).toEqual({ title: 'Water' });
  });

  it('checks a reminder as a whole', () => {
    expect(reminderProblems({ anchor: 'time', time: '08:00', recurrence: null })).toHaveLength(1);
    expect(reminderProblems({ anchor: 'activity_start', activity: null })).toHaveLength(1);
    expect(
      reminderProblems({ anchor: 'time', time: '08:00', recurrence: { freq: 'once' } }),
    ).toHaveLength(0);
  });
});

describe('push endpoints', () => {
  it('accepts browser push services only', () => {
    expect(isPushServiceEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isPushServiceEndpoint('https://web.push.apple.com/QGx')).toBe(true);
    expect(isPushServiceEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(
      true,
    );
    expect(isPushServiceEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true);
    expect(isPushServiceEndpoint('https://169.254.169.254/latest')).toBe(false);
    expect(isPushServiceEndpoint('https://fcm.googleapis.com.evil.example/x')).toBe(false);
    expect(isPushServiceEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isPushServiceEndpoint('http://fcm.googleapis.com/x')).toBe(false);
  });
});
