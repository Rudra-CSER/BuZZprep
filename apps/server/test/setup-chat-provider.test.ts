import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/lib/errors';
import { createAiService } from '../src/modules/ai/ai.service';
import { AiProviderError, parseDuration, retryAfterOf } from '../src/modules/ai/providers/http';
import { createOpenAiWriter } from '../src/modules/ai/providers/openai-writer';
import type { JsonRequest, JsonWriter } from '../src/modules/ai/providers/types';
import {
  runSetupTurn,
  setupChatError,
  setupChatRequestSchema,
  withOneRetry,
} from '../src/modules/onboarding/setup-chat.service';
import { testEnv } from './helpers';

/**
 * How the setup chat copes with a busy or flaky provider (Groq's free plan allows 8,000 tokens a
 * minute on gpt-oss-120b; its strict JSON mode sometimes fails). No network: fetch is mocked.
 */

const KEY = 'gsk_test_key_never_logged';
type Reply = { status?: number; body: unknown; headers?: Record<string, string> };

function mockFetch(...replies: Reply[]) {
  const bodies: Record<string, unknown>[] = [];
  const queue = [...replies];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      const next = queue.shift() ?? { status: 500, body: {} };
      return new Response(JSON.stringify(next.body), {
        status: next.status ?? 200,
        headers: next.headers,
      });
    }),
  );
  return bodies;
}

afterEach(() => vi.unstubAllGlobals());

const groq = () =>
  createOpenAiWriter({
    provider: 'groq',
    label: 'Groq',
    keyEnv: 'GROQ_API_KEY',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKey: KEY,
    model: 'openai/gpt-oss-120b',
    timeoutMs: 5000,
  });

const request: JsonRequest = {
  system: 'system',
  user: 'user',
  schemaName: 'setup_turn',
  schema: { type: 'object' },
  maxTokens: 2000,
  reasoningEffort: 'low',
};
const ok = (content: unknown) => ({
  body: { choices: [{ message: { content: JSON.stringify(content) } }] },
});

describe('provider wait hints', () => {
  it('reads Retry-After and Groq’s reset headers', () => {
    expect(retryAfterOf(new Headers({ 'retry-after': '7' }))).toBe(7000);
    expect(retryAfterOf(new Headers({ 'x-ratelimit-reset-tokens': '7.66s' }))).toBe(7660);
    expect(
      retryAfterOf(
        new Headers({
          'x-ratelimit-reset-tokens': '2.5s',
          'x-ratelimit-reset-requests': '2m59.56s',
        }),
      ),
    ).toBe(179_560);
    expect(retryAfterOf(new Headers())).toBeNull();
    expect(parseDuration('120ms')).toBe(120);
    expect(parseDuration('1h2m')).toBe(3_720_000);
    expect(parseDuration('soon')).toBeNull();
  });
});

describe('Groq writer for the setup chat', () => {
  it('asks gpt-oss for low reasoning effort and a token cap', async () => {
    const bodies = mockFetch(ok({ reply: 'hi' }));
    await expect(groq().generateJson(request)).resolves.toEqual({ reply: 'hi' });
    expect(bodies[0]).toMatchObject({
      reasoning_effort: 'low',
      max_completion_tokens: 2000,
      response_format: { type: 'json_schema', json_schema: { strict: true } },
    });
    // Without the hint (journal notes), nothing changes.
    const plain = mockFetch(ok({ reply: 'hi' }));
    await groq().generateJson({ ...request, reasoningEffort: undefined });
    expect(plain[0]).not.toHaveProperty('reasoning_effort');
    expect(plain[0]).not.toHaveProperty('max_completion_tokens');
  });

  it('uses the output of a failed strict generation when it is valid JSON', async () => {
    const bodies = mockFetch({
      status: 400,
      body: {
        error: {
          message: 'Generated JSON does not match the expected schema.',
          code: 'json_validate_failed',
          failed_generation: '{"reply":"Which sport?","updates":[]}',
        },
      },
    });
    await expect(groq().generateJson(request)).resolves.toEqual({
      reply: 'Which sport?',
      updates: [],
    });
    expect(bodies).toHaveLength(1);
  });

  it('asks once more when a failed strict generation is unusable', async () => {
    const bodies = mockFetch(
      {
        status: 400,
        body: {
          error: { message: 'failed', code: 'json_validate_failed', failed_generation: '{"re' },
        },
      },
      ok({ reply: 'second try' }),
    );
    await expect(groq().generateJson(request)).resolves.toEqual({ reply: 'second try' });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ response_format: { type: 'json_schema' } });
  });

  it('reports rate limits with the wait Groq asked for', async () => {
    mockFetch({
      status: 429,
      headers: { 'retry-after': '9' },
      body: { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } },
    });
    const err = (await groq()
      .generateJson(request)
      .catch((e: unknown) => e)) as AiProviderError;
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.status).toBe(429);
    expect(err.details).toMatchObject({ retryAfterMs: 9000, code: 'rate_limit_exceeded' });
    expect(err.message).not.toContain(KEY);
  });
});

describe('setup chat retries and messages', () => {
  const busy = (ms: number | null) =>
    new AiProviderError('busy', 429, true, { retryAfterMs: ms, code: 'rate_limit_exceeded' });

  it('waits out a short rate limit once, then answers', async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await withOneRetry(
      async () => {
        calls++;
        if (calls === 1) throw busy(6600);
        return 'answer';
      },
      async (ms) => void waits.push(ms),
    );
    expect(result).toBe('answer');
    expect(waits).toEqual([6850]);
  });

  it('does not wait long, and does not repeat timeouts', async () => {
    const sleep = vi.fn(async () => {});
    await expect(withOneRetry(() => Promise.reject(busy(40_000)), sleep)).rejects.toBeInstanceOf(
      AiProviderError,
    );
    const timeout = new AiProviderError('slow', null, true, { code: 'timeout' });
    await expect(withOneRetry(() => Promise.reject(timeout), sleep)).rejects.toBe(timeout);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('turns provider failures into clear messages', () => {
    const limited = setupChatError(busy(40_000), 'Groq', 'groq') as AppError;
    expect(limited.status).toBe(429);
    expect(limited.code).toBe('ai_busy');
    expect(limited.message).toBe(
      'Groq is getting more messages per minute than its plan allows. It frees up in about 40 seconds.',
    );
    expect(limited.details).toEqual({ retryAfterSeconds: 40 });
    const key = setupChatError(new AiProviderError('no', 401, false), 'Groq', 'groq') as AppError;
    expect(key.message).toMatch(/rejected the server’s API key/);
    const other = new Error('bug');
    expect(setupChatError(other, 'Groq', 'groq')).toBe(other);
  });

  it('answers the turn after one rate-limited try', async () => {
    let calls = 0;
    const writer: JsonWriter = {
      provider: 'groq',
      label: 'Groq',
      model: 'openai/gpt-oss-120b',
      async generateJson() {
        calls++;
        if (calls === 1) throw busy(1000);
        return {
          understood: '',
          updates: [{ field: 'tracksConfirmed', value: 'yes' }],
          reply: 'Do you want a day off?',
          quickReplies: [],
          done: false,
        };
      },
    };
    const input = setupChatRequestSchema.parse({
      messages: [
        { role: 'assistant', text: 'Keep these subjects?' },
        { role: 'user', text: 'yes' },
      ],
      facts: { templateKey: 'career_transition' },
      timezone: 'Asia/Kolkata',
      today: '2026-12-06',
    });
    const out = await runSetupTurn(writer, input, null, async () => {});
    expect(calls).toBe(2);
    expect(out.facts.tracksConfirmed).toBe(true);
  });
});

describe('setup chat provider choice', () => {
  it('can use Claude for the chat while notes stay on Groq', () => {
    const ai = createAiService(
      testEnv({
        LLM_MODEL_API_KEY: KEY,
        ANTHROPIC_API_KEY: 'sk-ant-test',
        AI_SETUP_PROVIDER: 'anthropic',
      }),
    );
    expect(ai.describe().notes).toEqual({ provider: 'Groq', model: 'openai/gpt-oss-120b' });
    expect(ai.describe().setup).toEqual({ provider: 'Anthropic', model: 'claude-sonnet-5-5' });
  });

  it('says which key is missing when the chosen provider has none', () => {
    const ai = createAiService(testEnv({ LLM_MODEL_API_KEY: KEY, AI_SETUP_PROVIDER: 'anthropic' }));
    expect(ai.setupWriter).toBeNull();
    expect(ai.notes.map((n) => n.message).join('\n')).toMatch(
      /Setup chat is off: set ANTHROPIC_API_KEY/,
    );
  });
});
