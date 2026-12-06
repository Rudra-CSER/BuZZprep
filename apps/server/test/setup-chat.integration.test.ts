import { answersFromSetupFacts, logicalDateOf } from '@buzzprep/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { ensureIndexes } from '../src/db/connection';
import { AiUsage } from '../src/db/models';
import { AiService } from '../src/modules/ai/ai.service';
import type { JsonRequest, JsonWriter } from '../src/modules/ai/providers/types';
import { CLIENT_HEADERS as H, FakePushSender, ManualNotificationService, testEnv } from './helpers';

/**
 * The setup chat routes against a real MongoDB, with a scripted model.
 * Run with:  MONGODB_TEST_URI=mongodb://127.0.0.1:27017/buzzprep_test npm test -w @buzzprep/server
 * Skipped when the variable is unset.
 */
const MONGO = process.env.MONGODB_TEST_URI;
const ZONE = 'Asia/Kolkata';

class ScriptedWriter implements JsonWriter {
  readonly provider = 'fake';
  readonly label = 'Fake';
  readonly model = 'fake-setup';
  calls: JsonRequest[] = [];
  async generateJson(request: JsonRequest) {
    this.calls.push(request);
    return {
      understood: 'Preparing for SDE interviews.',
      updates: [{ field: 'templateKey', value: 'sde_interview' }],
      reply: 'By when do you want to be ready?',
      quickReplies: ['3 months', '6 months'],
      done: false,
    };
  }
}

describe.skipIf(!MONGO)('Setup chat (MongoDB)', () => {
  const env = testEnv();
  const service = new ManualNotificationService(env, new FakePushSender());
  const writer = new ScriptedWriter();
  const app = createApp({
    env,
    notifications: service,
    ai: new AiService(null, writer, 100, [], writer, 2),
  });
  const noAi = createApp({ env, notifications: service, ai: new AiService(null, null, 100) });
  const user = request.agent(app);
  const today = logicalDateOf(Date.now(), { zone: ZONE, dayBoundaryMinutes: 240 });
  const body = {
    messages: [
      { role: 'assistant', text: 'What are you preparing for?' },
      { role: 'user', text: 'product company interviews' },
    ],
    facts: {},
    timezone: ZONE,
    today,
  };

  beforeAll(async () => {
    await mongoose.connect(MONGO!);
    await mongoose.connection.dropDatabase();
    await ensureIndexes();
    const res = await user.post('/api/v1/auth/register').set(H).send({
      email: 'setup@example.com',
      password: 'correct horse battery',
      displayName: 'Setup Tester',
      timezone: ZONE,
    });
    expect(res.status).toBe(201);
  });

  afterAll(async () => {
    service.stop();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('says which provider reads the answers, and that nothing is saved yet', async () => {
    const res = await user.get('/api/v1/onboarding/assistant');
    expect(res.body).toEqual({
      available: true,
      provider: 'Fake',
      model: 'fake-setup',
      savedFacts: null,
      savedSubjectTopics: {},
    });
  });

  it('answers chat turns and stores nothing but a usage count', async () => {
    const res = await user.post('/api/v1/onboarding/chat').set(H).send(body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      reply: 'By when do you want to be ready?',
      facts: { templateKey: 'sde_interview' },
      done: false,
    });
    expect(res.body.missing[0]).toBe('timeline');
    expect(writer.calls.at(-1)!.user).toContain("The user's name: Setup Tester.");
    const usage = await AiUsage.find().lean();
    expect(usage).toHaveLength(1);
    expect(Object.keys(usage[0]!).sort()).toEqual([
      '__v',
      '_id',
      'createdAt',
      'feature',
      'purgeAt',
      'userId',
    ]);
  });

  it('caps chat turns per day', async () => {
    expect((await user.post('/api/v1/onboarding/chat').set(H).send(body)).status).toBe(200);
    const third = await user.post('/api/v1/onboarding/chat').set(H).send(body);
    expect(third.status).toBe(429);
  });

  it('rejects malformed requests', async () => {
    const res = await user
      .post('/api/v1/onboarding/chat')
      .set(H)
      .send({ ...body, messages: [{ role: 'assistant', text: 'Hi' }] });
    expect(res.status).toBe(400);
  });

  it('offers the saved setup as known facts on a re-run', async () => {
    const answers = answersFromSetupFacts(
      { templateKey: 'gate', hasFixedWork: false, exercise: true, exerciseActivity: 'Yoga' },
      { timezone: ZONE, today },
    );
    expect((await user.post('/api/v1/onboarding/complete').set(H).send({ answers })).status).toBe(
      200,
    );
    const res = await user.get('/api/v1/onboarding/assistant');
    expect(res.body.savedFacts).toMatchObject({
      templateKey: 'gate',
      hasFixedWork: false,
      exerciseActivity: 'Yoga',
    });
  });

  it('is off without an AI provider', async () => {
    const agent = request.agent(noAi);
    await agent.post('/api/v1/auth/login').set(H).send({
      email: 'setup@example.com',
      password: 'correct horse battery',
    });
    expect((await agent.get('/api/v1/onboarding/assistant')).body).toMatchObject({
      available: false,
      savedFacts: null,
    });
    expect((await agent.post('/api/v1/onboarding/chat').set(H).send(body)).status).toBe(503);
  });
});
