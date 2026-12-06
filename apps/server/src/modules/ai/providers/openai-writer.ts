import { AiProviderError, parseModelJson, postJson } from './http';
import type { JsonRequest, JsonWriter } from './types';

interface Config {
  provider: string;
  label: string;
  /** Env variable holding the key, named in error messages. */
  keyEnv: string | null;
  baseUrl: string;
  apiKey: string | null;
  model: string;
  timeoutMs: number;
}

interface ChatResponse {
  choices?: { message?: { content?: string | null; refusal?: string | null } }[];
}

/**
 * Chat Completions with a JSON Schema response format. Widely implemented, so the same code
 * talks to OpenAI and to OpenAI-compatible local servers (Ollama, LM Studio, vLLM). Servers
 * that don't support schemas get plain JSON mode with the schema in the instructions.
 */
export function createOpenAiWriter(cfg: Config): JsonWriter {
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = cfg.apiKey
    ? { authorization: `Bearer ${cfg.apiKey}` }
    : {};
  const call = (body: unknown) =>
    postJson(url, body, {
      headers,
      timeoutMs: cfg.timeoutMs,
      provider: cfg,
    }) as Promise<ChatResponse>;

  return {
    provider: cfg.provider,
    label: cfg.label,
    model: cfg.model,
    async generateJson({
      system,
      user,
      schemaName,
      schema,
      maxTokens,
      reasoningEffort,
    }: JsonRequest) {
      const messages = [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ];
      // Groq's gpt-oss models think before answering; a lower effort (when the caller asks for
      // it) answers faster and uses fewer tokens of the per-minute limit.
      const tuning =
        reasoningEffort && cfg.provider === 'groq' && /gpt-oss/i.test(cfg.model)
          ? { reasoning_effort: reasoningEffort, max_completion_tokens: maxTokens }
          : {};
      const strict = {
        model: cfg.model,
        messages,
        ...tuning,
        response_format: {
          type: 'json_schema',
          json_schema: { name: schemaName, strict: true, schema },
        },
      };
      let data: ChatResponse;
      try {
        data = await call(strict);
      } catch (err) {
        if (!(err instanceof AiProviderError) || err.status !== 400) throw err;
        if (err.details.code === 'json_validate_failed') {
          // Groq's constrained decoding still fails now and then. Its failed output is often
          // usable JSON (the caller validates it anyway); otherwise ask once more.
          const salvaged = jsonObjectOrNull(err.details.failedGeneration);
          if (salvaged) return salvaged;
          data = await call(strict);
        } else if (/response_format|json_schema|schema/i.test(err.message)) {
          data = await call({
            model: cfg.model,
            ...tuning,
            messages: [
              {
                role: 'system',
                content: `${system}\n\nReply with only a JSON object that matches this JSON Schema:\n${JSON.stringify(schema)}`,
              },
              { role: 'user', content: user },
            ],
            response_format: { type: 'json_object' },
          });
        } else throw err;
      }
      const message = data.choices?.[0]?.message;
      if (message?.refusal) {
        throw new AiProviderError('The model declined to process this entry.', null, false);
      }
      return parseModelJson(message?.content);
    },
  };
}

/** Parse text as a JSON object; null when it isn't one. */
function jsonObjectOrNull(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value = parseModelJson(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
