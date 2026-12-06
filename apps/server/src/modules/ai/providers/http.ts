/**
 * Minimal HTTP helpers for AI providers (no SDKs): timeouts, error classification, and error
 * messages that never contain the API key or the request body.
 */

/** What else the provider's answer said, beyond the status (never anything from the request). */
export interface AiErrorDetails {
  /** How long the provider asked us to wait (Retry-After or rate-limit reset headers). */
  retryAfterMs?: number | null;
  /** The provider's error code (e.g. "rate_limit_exceeded", "json_validate_failed"), or "timeout". */
  code?: string | null;
  /** Groq: the output that failed schema validation, if any. */
  failedGeneration?: string | null;
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    /** HTTP status from the provider, or null for network errors and bad responses. */
    readonly status: number | null,
    /** Worth retrying later (rate limits, overload, timeouts, network). */
    readonly retryable: boolean,
    readonly details: AiErrorDetails = {},
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

/** Who is being called, so errors can name the provider and the variable holding its key. */
export interface ProviderRef {
  label: string;
  keyEnv: string | null;
}

interface RequestOptions {
  headers: Record<string, string>;
  timeoutMs: number;
  provider?: ProviderRef;
}

export async function postJson(
  url: string,
  body: unknown,
  { headers, timeoutMs, provider }: RequestOptions,
): Promise<unknown> {
  return send(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs,
    provider,
  });
}

export async function postForm(
  url: string,
  form: FormData,
  { headers, timeoutMs, provider }: RequestOptions,
): Promise<unknown> {
  // fetch sets the multipart boundary itself; never set content-type by hand here.
  return send(url, { method: 'POST', headers, body: form, timeoutMs, provider });
}

async function send(
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string | FormData;
    timeoutMs: number;
    provider?: ProviderRef;
  },
): Promise<unknown> {
  const who = init.provider?.label;
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: AbortSignal.timeout(init.timeoutMs),
    });
  } catch (err) {
    const timedOut = (err as Error).name === 'TimeoutError';
    throw new AiProviderError(
      timedOut
        ? `${who ?? 'The AI provider'} did not answer in time.`
        : `Could not reach ${who ?? 'the AI provider'}.`,
      null,
      true,
      { code: timedOut ? 'timeout' : 'network' },
    );
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON error pages (proxies, gateways) are handled below by status.
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: unknown; failed_generation?: unknown } } | null)?.error;
    throw new AiProviderError(
      describeFailure(res.status, data, init.provider),
      res.status,
      isRetryable(res.status),
      {
        retryAfterMs: retryAfterOf(res.headers),
        code: typeof err?.code === 'string' ? err.code : null,
        failedGeneration:
          typeof err?.failed_generation === 'string'
            ? err.failed_generation.slice(0, 50_000)
            : null,
      },
    );
  }
  if (data === null) {
    throw new AiProviderError(
      `${who ?? 'The AI provider'} sent an empty answer.`,
      res.status,
      true,
    );
  }
  return data;
}

/**
 * How long to wait before trying again: `Retry-After` (seconds or a date), else the longer of
 * the rate-limit reset headers Groq and OpenAI send ("7.66s", "2m59.56s", "120ms").
 */
export function retryAfterOf(headers: Headers, now = Date.now()): number | null {
  const header = headers.get('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
    const at = Date.parse(header);
    if (!Number.isNaN(at)) return Math.max(0, at - now);
  }
  const resets = ['x-ratelimit-reset-tokens', 'x-ratelimit-reset-requests']
    .map((name) => parseDuration(headers.get(name)))
    .filter((ms): ms is number => ms !== null);
  return resets.length > 0 ? Math.max(...resets) : null;
}

/** "7.66s", "2m59.56s", "1h2m", "120ms" → milliseconds; null when it isn't a duration. */
export function parseDuration(text: string | null): number | null {
  if (!text) return null;
  let total = 0;
  let matched = false;
  for (const [, value, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    const n = Number(value);
    total += unit === 'h' ? n * 3_600_000 : unit === 'm' ? n * 60_000 : unit === 's' ? n * 1000 : n;
  }
  return matched ? Math.round(total) : null;
}

export function isRetryable(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function describeFailure(status: number, data: unknown, provider?: ProviderRef): string {
  const who = provider?.label ?? 'The AI provider';
  if (status === 401 || status === 403) {
    const which = provider?.keyEnv ? `${provider.keyEnv} in` : 'the key in';
    return `${who} rejected the API key. Check ${which} the server’s .env file.`;
  }
  if (status === 429) return `${who} is rate limiting requests. It will be retried.`;
  if (status >= 500) return `${who} is having trouble right now. It will be retried.`;
  const message = providerMessage(data);
  return message ? `${who} refused the request: ${message}` : `AI request failed (${status}).`;
}

/** OpenAI and Groq: { error: { message } } · Anthropic: { type: "error", error: { message } }. */
function providerMessage(data: unknown): string | null {
  const err = (data as { error?: { message?: unknown } } | null)?.error;
  const message = typeof err?.message === 'string' ? err.message : null;
  return message ? message.slice(0, 300) : null;
}

/** Parse JSON a model returned as text, tolerating Markdown code fences (local models). */
export function parseModelJson(text: unknown): unknown {
  if (typeof text !== 'string' || !text.trim()) {
    throw new AiProviderError('The model returned no content.', null, true);
  }
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(unfenced);
  } catch {
    throw new AiProviderError('The model returned malformed JSON.', null, true);
  }
}
