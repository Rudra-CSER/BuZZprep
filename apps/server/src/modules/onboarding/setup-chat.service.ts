import {
  addDays,
  answerFromMessage,
  answersFromSetupFacts,
  careerSuggestionsSchema,
  clarifyQuestion,
  subjectTopicsFromAnswers,
  TEMPLATE_KEYS,
  type CareerSuggestions,
  applySetupUpdates,
  describeIssue,
  generatePlan,
  isLocalDate,
  isSkipReply,
  localDateSchema,
  missingSetupTopics,
  onboardingAnswersSchema,
  sanitizeSetupFacts,
  SETUP_FIELD_KEYS,
  setupConflicts,
  setupFactsFromAnswers,
  setupQuestion,
  stuckQuestion,
  timezoneSchema,
  typicalAnswer,
  type LocalDate,
  type MissingTopic,
  type SetupFacts,
  type SetupField,
  type SetupQuestion,
  type SetupTopic,
  type SetupUpdate,
} from '@buzzprep/shared';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { AiUsage, User } from '../../db/models';
import { AppError, badRequest, unavailable } from '../../lib/errors';
import { logger } from '../../lib/logger';
import type { AiService } from '../ai/ai.service';
import { AiProviderError } from '../ai/providers/http';
import type { JsonWriter } from '../ai/providers/types';
import { getProfile } from '../profile/profile.service';
import {
  buildSetupTurnPrompt,
  buildSuggestPrompt,
  SETUP_SYSTEM_PROMPT,
  SETUP_TURN_SCHEMA,
  SUGGEST_SCHEMA,
  SUGGEST_SYSTEM_PROMPT,
} from './setup-chat.prompt';

export const setupChatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().trim().min(1).max(2000),
        /** For assistant messages: the fields it asked for, as this server reported them. */
        asks: z.array(z.string().max(40)).max(20).optional(),
      }),
    )
    .min(1)
    .max(120),
  facts: z.unknown().optional(),
  timezone: timezoneSchema,
  today: localDateSchema,
});
export type SetupChatRequest = z.infer<typeof setupChatRequestSchema>;

export interface SetupChatTurn {
  reply: string;
  quickReplies: string[];
  facts: SetupFacts;
  missing: SetupTopic[];
  done: boolean;
  /** The fields the reply asks for; the browser sends them back with the message. */
  asks: SetupField[];
}

const READY = 'That’s everything I need. Your plan is below: create it, or tell me what to change.';

const FIELDS = new Set<string>(SETUP_FIELD_KEYS);
const asFields = (list: readonly string[] | undefined): SetupField[] =>
  (list ?? []).filter((k): k is SetupField => FIELDS.has(k));
const isKnown = (f: SetupFacts, k: SetupField) => (f as Record<string, unknown>)[k] !== undefined;
const sameFields = (a: readonly string[], b: readonly string[] | undefined) =>
  !!b && a.length > 0 && a.length === b.length && a.every((k) => b.includes(k));
/** For comparing two replies: case, punctuation and spacing don't count. */
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** What the setup chat may use: off when no provider is configured or AI_SETUP_CHAT=off. */
export function setupAssistantInfo(ai: AiService) {
  const setup = ai.describe().setup;
  return setup
    ? { available: true as const, provider: setup.provider, model: setup.model }
    : { available: false as const, provider: null, model: null };
}

/**
 * Facts from the user's saved setup, so a re-run starts from what is already known, and the
 * topics of their own subjects (facts only hold the titles).
 */
export async function savedSetup(userId: Types.ObjectId): Promise<{
  savedFacts: SetupFacts | null;
  savedSubjectTopics: Record<string, string[]>;
}> {
  const profile = await getProfile(userId);
  const parsed = onboardingAnswersSchema.safeParse(profile.onboardingAnswers);
  return parsed.success
    ? {
        savedFacts: setupFactsFromAnswers(parsed.data),
        savedSubjectTopics: subjectTopicsFromAnswers(parsed.data),
      }
    : { savedFacts: null, savedSubjectTopics: {} };
}

async function assertWithinSetupLimit(
  userId: Types.ObjectId,
  limit: number,
  now: Date,
  feature: 'setup_chat' | 'setup_suggest' = 'setup_chat',
) {
  const since = new Date(now.getTime() - 24 * 3600_000);
  const used = await AiUsage.countDocuments({
    userId,
    feature: { $in: ['setup_chat', 'setup_suggest'] },
    createdAt: { $gte: since },
  });
  if (used >= limit) {
    throw new AppError(
      429,
      'rate_limited',
      `You’ve used today’s ${limit} setup messages. Continue with the step-by-step setup, or try again tomorrow.`,
    );
  }
  await AiUsage.create({ userId, feature, purgeAt: new Date(now.getTime() + 48 * 3600_000) });
}

/** The model's output, untrusted: keep only well-formed parts, within limits. */
export function normalizeTurn(raw: unknown): {
  updates: SetupUpdate[];
  reply: string;
  quickReplies: string[];
  done: boolean;
  asking: SetupField[];
} {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const updates = (Array.isArray(o.updates) ? o.updates : [])
    .filter(
      (u): u is SetupUpdate =>
        !!u &&
        typeof u === 'object' &&
        typeof (u as SetupUpdate).field === 'string' &&
        typeof (u as SetupUpdate).value === 'string',
    )
    .slice(0, 40)
    .map((u) => ({ field: u.field.slice(0, 40), value: u.value.slice(0, 600) }));
  // Control characters out, line breaks kept.
  const clean = (s: string) => s.replace(/\p{Cc}/gu, (c) => (c === '\n' ? c : '')).trim();
  const reply = typeof o.reply === 'string' ? clean(o.reply).slice(0, 700) : '';
  const seen = new Set<string>();
  const quickReplies = (Array.isArray(o.quickReplies) ? o.quickReplies : [])
    .filter((q): q is string => typeof q === 'string')
    .map((q) => clean(q).replace(/\s+/g, ' ').slice(0, 48).trim())
    .filter((q) => q && !seen.has(q.toLowerCase()) && seen.add(q.toLowerCase()))
    .slice(0, 4);
  const asking = [
    ...new Set(
      asFields(Array.isArray(o.asking) ? o.asking.filter((k) => typeof k === 'string') : []),
    ),
  ].slice(0, 12);
  return { updates, reply, quickReplies, done: o.done === true, asking };
}

/** Wait this long at most (inside one chat turn) before trying the provider again. */
const MAX_RETRY_WAIT_MS = 12_000;

/**
 * Someone is waiting on the answer, so a temporary failure gets one more try: after the wait a
 * rate limit asks for (if short), or a second for a dropped connection or unusable output.
 * Timeouts are not repeated: they already took long.
 */
export async function withOneRetry<T>(
  call: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (!(err instanceof AiProviderError) || !err.retryable || err.details.code === 'timeout') {
      throw err;
    }
    const wait = err.status === 429 ? (err.details.retryAfterMs ?? 3000) : 1000;
    if (wait > MAX_RETRY_WAIT_MS) throw err;
    await sleep(wait + 250);
    return call();
  }
}

/** "about 20 seconds", "about 3 minutes", "a few hours". */
function waitLabel(ms: number): string {
  const seconds = Math.max(5, Math.ceil(ms / 1000));
  if (seconds < 90) return `about ${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 90 ? `about ${minutes} minutes` : 'a few hours';
}

/** What the person sees when the provider fails, by cause. Logs never include their words. */
export function setupChatError(err: unknown, label: string, provider: string): unknown {
  if (!(err instanceof AiProviderError)) return err;
  logger.warn(
    {
      provider,
      status: err.status,
      code: err.details.code ?? null,
      retryAfterMs: err.details.retryAfterMs ?? null,
    },
    'Setup chat: provider error',
  );
  if (err.status === 429) {
    const wait = err.details.retryAfterMs ?? 20_000;
    return new AppError(
      429,
      'ai_busy',
      `${label} is getting more messages per minute than its plan allows. It frees up in ${waitLabel(wait)}.`,
      { retryAfterSeconds: Math.max(5, Math.ceil(wait / 1000)) },
    );
  }
  if (err.status === 401 || err.status === 403) {
    return unavailable(
      `${label} rejected the server’s API key, so the assistant can’t answer. Continue with the step-by-step setup.`,
    );
  }
  if (err.details.code === 'timeout') {
    return unavailable(`${label} took too long to answer. Try again in a moment.`);
  }
  return unavailable(
    'The assistant couldn’t answer just now. Try again, or continue with the step-by-step setup.',
  );
}

/** Plan problems once everything needed is known (all of them, accepted ones included). */
function planProblems(
  facts: SetupFacts,
  missing: MissingTopic[],
  ctx: { timezone: string; today: LocalDate },
) {
  if (missing.length > 0) return [];
  const parsed = onboardingAnswersSchema.safeParse(answersFromSetupFacts(facts, ctx));
  if (!parsed.success) return [];
  return generatePlan(parsed.data).issues.map(describeIssue);
}

/** The problems to bring up: the ones the user hasn't said they're fine with. */
function openProblems(
  facts: SetupFacts,
  missing: MissingTopic[],
  ctx: { timezone: string; today: LocalDate },
) {
  const accepted = new Set(facts.acceptedProblems ?? []);
  return planProblems(facts, missing, ctx).filter((p) => !accepted.has(p));
}

/**
 * One turn: the model reads the latest message in context and reports facts and the next
 * question; the server validates the facts and decides what is still missing and when the setup
 * is complete. The browser holds the conversation (nothing of it is stored here).
 */
export async function setupChatTurn(
  userId: Types.ObjectId,
  input: SetupChatRequest,
  ai: AiService,
  now = new Date(),
): Promise<SetupChatTurn> {
  const writer = ai.setupWriter;
  if (!writer) throw unavailable('The setup assistant is not available on this server.');
  const last = input.messages.at(-1)!;
  if (last.role !== 'user') throw badRequest('The last message must be from the user');
  const serverToday = now.toISOString().slice(0, 10);
  if (
    !isLocalDate(input.today) ||
    input.today < addDays(serverToday, -2) ||
    input.today > addDays(serverToday, 2)
  ) {
    throw badRequest('Your device’s date looks wrong; check the clock and try again.');
  }

  await assertWithinSetupLimit(userId, ai.setupDailyLimit, now);
  const user = await User.findById(userId).select('displayName').lean();
  return runSetupTurn(writer, input, user?.displayName ?? null);
}

/** The turn's answer, once the facts are settled: the next question, or the plan. */
function respond(
  facts: SetupFacts,
  ctx: { timezone: string; today: LocalDate },
  lead: string,
): SetupChatTurn {
  const missing = missingSetupTopics(facts);
  const conflicts = setupConflicts(facts);
  const base = { facts, missing: missing.map((m) => m.topic), quickReplies: [] as string[] };
  if (conflicts.length > 0) {
    return { ...base, reply: `${lead}\n\n${conflicts[0]}`, done: false, asks: [] };
  }
  if (missing.length === 0) return { ...base, reply: `${lead} ${READY}`, done: true, asks: [] };
  const q = setupQuestion(missing[0]!, facts, ctx);
  return {
    ...base,
    reply: `${lead}\n\n${q.text}`,
    quickReplies: q.quickReplies,
    done: false,
    asks: q.asks,
  };
}

/** The part of a missing topic that a question asked about. */
function askedPart(topic: MissingTopic, asked: readonly SetupField[]): MissingTopic {
  const fields = topic.fields.filter((k) => asked.includes(k));
  return { topic: topic.topic, fields: fields.length > 0 ? fields : topic.fields };
}

/**
 * The turn itself, without the database (tests call this with a fake writer).
 *
 * The model reads the answer and writes the next question; around it, code makes sure the chat
 * keeps moving: "skip" or "I don't know" takes a typical value, a short answer the model failed
 * to record is read directly, a value that couldn't be read is asked for with an example, the
 * model never asks again for what was just answered, and the same thing is never asked a third
 * time without a way out (a fourth time, a typical value is used).
 */
export async function runSetupTurn(
  writer: JsonWriter,
  input: SetupChatRequest,
  name: string | null,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<SetupChatTurn> {
  const facts = sanitizeSetupFacts(input.facts);
  const ctx = { timezone: facts.timezone ?? input.timezone, today: input.today };
  const missing = missingSetupTopics(facts);
  const message = input.messages.at(-1)!.text;
  const earlier = input.messages.slice(0, -1);
  /** What earlier assistant messages asked for, newest first (undefined: not recorded). */
  const history = earlier
    .filter((m) => m.role === 'assistant')
    .reverse()
    .map((m) => (m.asks ? asFields(m.asks) : undefined));
  const lastText = [...earlier].reverse().find((m) => m.role === 'assistant')?.text ?? '';
  // What the latest message answers: as recorded, or for older chats the first missing topic.
  const lastAsks = history[0] ?? missing[0]?.fields ?? [];
  const askedMissing = lastAsks.filter((k) => !isKnown(facts, k));
  const askedTopic = missing.find((m) => m.fields.some((k) => askedMissing.includes(k)));

  // "skip", "idk", "you decide": a typical value for what was asked, without the model.
  if (askedTopic && isSkipReply(message)) {
    const typical = typicalAnswer(askedPart(askedTopic, askedMissing), facts, ctx);
    if (typical) {
      return respond(
        { ...facts, ...typical.facts },
        ctx,
        `OK, I’ll go with ${typical.label} for now; you can change it any time.`,
      );
    }
  }

  const prompt = buildSetupTurnPrompt({
    today: input.today,
    timezone: ctx.timezone,
    name,
    facts,
    missing,
    lastAsks,
    conflicts: setupConflicts(facts),
    problems: openProblems(facts, missing, ctx),
    history: earlier,
    message,
  });

  let raw: unknown;
  try {
    raw = await withOneRetry(
      () =>
        writer.generateJson({
          system: SETUP_SYSTEM_PROMPT,
          user: prompt,
          schemaName: 'setup_turn',
          schema: SETUP_TURN_SCHEMA as unknown as Record<string, unknown>,
          maxTokens: 2000,
          reasoningEffort: 'low',
        }),
      sleep,
    );
  } catch (err) {
    throw setupChatError(err, writer.label, writer.provider);
  }

  const turn = normalizeTurn(raw);
  let result = applySetupUpdates(facts, turn.updates, { today: input.today });
  const filled = new Set<SetupField>(result.applied);
  const startOver = filled.has('startOver');

  // The model recorded nothing for what was asked: read a short answer directly.
  let readDirectly: SetupField[] = [];
  if (!startOver && askedMissing.length > 0 && !askedMissing.some((k) => filled.has(k))) {
    const extra = answerFromMessage(askedMissing, message, result.facts);
    if (extra.length > 0) {
      const more = applySetupUpdates(result.facts, extra, { today: input.today });
      result = {
        ...more,
        applied: [...result.applied, ...more.applied],
        rejected: result.rejected,
      };
      readDirectly = more.applied;
      for (const k of more.applied) filled.add(k);
    }
  }

  // "Fine as it is": remember the problems the user accepted, so they don't come up again.
  let next: SetupFacts = result.facts;
  if (next.keepPlan !== undefined) {
    const { keepPlan, ...rest } = next;
    next = keepPlan
      ? {
          ...rest,
          acceptedProblems: planProblems(rest, missingSetupTopics(rest), ctx).slice(0, 10),
        }
      : rest;
  }

  const nextMissing = missingSetupTopics(next);
  const conflicts = setupConflicts(next);
  const done = nextMissing.length === 0 && conflicts.length === 0;
  const upcoming = nextMissing[0];

  let reply = turn.reply;
  let quickReplies = turn.quickReplies;
  let asks: SetupField[] = turn.asking;
  let rule = 'model';
  const use = (q: SetupQuestion, why: string, lead = '') => {
    reply = lead ? `${lead} ${q.text}` : q.text;
    quickReplies = q.quickReplies;
    asks = q.asks;
    rule = why;
  };

  // Values the model reported for what was asked that couldn't be read.
  const unreadable = asFields(
    result.rejected.map((r) => (r.field === 'deadlineMonths' ? 'deadline' : r.field)),
  ).filter((k) => !isKnown(next, k) && askedMissing.includes(k));

  if (done) {
    if (!reply || asks.some((k) => filled.has(k))) {
      reply = READY;
      quickReplies = [];
      asks = [];
    }
  } else if (conflicts.length > 0) {
    if (turn.done || !reply) reply = reply ? `${reply}\n\n${conflicts[0]}` : conflicts[0]!;
  } else if (unreadable.length > 0) {
    const topic = nextMissing.find((m) => m.fields.includes(unreadable[0]!)) ?? upcoming!;
    use(clarifyQuestion(unreadable[0]!, topic, next, ctx), 'unreadable');
  } else if (turn.done || !reply) {
    // It thought it was finished (its reply says the plan is ready) or said nothing.
    use(setupQuestion(upcoming!, next, ctx), 'missing');
  } else if (
    asks.some((k) => filled.has(k)) ||
    (readDirectly.length > 0 && !asks.some((k) => !isKnown(next, k)))
  ) {
    // It asks for what the user just gave: move on instead.
    use(setupQuestion(upcoming!, next, ctx), 'answered', readDirectly.length > 0 ? 'Got it.' : '');
  } else if (asks.length === 0 && reply.includes('?')) {
    // Asked without saying what: most likely the next thing that is missing.
    asks = upcoming!.fields;
  }

  // Never the same question a third time without a way out; a fourth time, use a typical value.
  if (!done && conflicts.length === 0 && upcoming) {
    let repeats = 0;
    for (const h of history) {
      if (!sameFields(asks, h)) break;
      repeats += 1;
    }
    const sameWords = !!lastText && plain(reply) === plain(lastText);
    const typical = typicalAnswer(askedPart(upcoming, asks), next, ctx);
    if (repeats >= 3 && typical && asks.some((k) => upcoming.fields.includes(k))) {
      logger.debug({ rule: 'typical', fields: asks }, 'Setup chat: used a typical value');
      return respond(
        { ...next, ...typical.facts },
        ctx,
        `I’ll go with ${typical.label} for now; you can change it any time.`,
      );
    }
    if (repeats >= 2 || sameWords) use(stuckQuestion(upcoming, next, ctx), 'stuck');
  }

  if (rule !== 'model' || result.rejected.length > 0 || readDirectly.length > 0) {
    // Field names and rules only: never the user's words.
    logger.debug(
      {
        rule,
        readDirectly,
        rejected: result.rejected.map((r) => `${r.field}: ${r.reason}`),
      },
      'Setup chat: adjusted the model’s turn',
    );
  }

  return {
    reply,
    quickReplies,
    facts: next,
    missing: nextMissing.map((m) => m.topic),
    done,
    asks,
  };
}

// ── Suggestions for a goal ──────────────────────────────────────────────────────────────────

const short = (max: number) => z.string().trim().max(max).optional();

export const setupSuggestRequestSchema = z
  .object({
    templateKey: z.enum(TEMPLATE_KEYS).optional(),
    goal: short(120),
    targetRole: short(80),
    skillName: short(60),
    companies: z.array(z.string().trim().max(60)).max(40).default([]),
    timezone: timezoneSchema,
  })
  .refine((r) => !!(r.goal || r.targetRole || r.skillName), {
    message: 'Add your goal or target role first.',
  });
export type SetupSuggestRequest = z.infer<typeof setupSuggestRequestSchema>;

/** Model output → clean suggestions: trimmed, capped, de-duplicated, nothing already listed. */
export function normalizeSuggestions(raw: unknown, listed: readonly string[]): CareerSuggestions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) =>
    typeof v === 'string'
      ? v
          .replace(/\p{Cc}/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, max)
          .trim()
      : '';
  const key = (v: string) => v.toLowerCase();
  const list = (v: unknown, max: number, items: number, exclude: readonly string[] = []) => {
    const seen = new Set(exclude.map(key));
    const out: string[] = [];
    for (const item of Array.isArray(v) ? v : []) {
      const value = str(item, max);
      if (!value || seen.has(key(value))) continue;
      seen.add(key(value));
      out.push(value);
      if (out.length === items) break;
    }
    return out;
  };
  const companies = list(o.companies, 60, 10, listed);
  const subjects = (Array.isArray(o.subjects) ? o.subjects : [])
    .map((s) => (s && typeof s === 'object' ? (s as Record<string, unknown>) : {}))
    .map((s) => ({ title: str(s.title, 60), topics: list(s.topics, 120, 12) }))
    .filter((s) => s.title && s.topics.length > 0)
    .slice(0, 6);
  const groups = (Array.isArray(o.groups) ? o.groups : [])
    .map((g) => (g && typeof g === 'object' ? (g as Record<string, unknown>) : {}))
    .map((g) => ({ name: str(g.name, 60), companies: list(g.companies, 60, 10) }))
    // Only nicknames the person actually used.
    .filter((g) => g.companies.length > 0 && listed.some((l) => key(l) === key(g.name)))
    .slice(0, 4);
  return careerSuggestionsSchema.parse({
    field: str(o.field, 60),
    goalTitle: str(o.goalTitle, 120),
    roles: list(o.roles, 60, 5),
    subjects,
    companies,
    stretchCompanies: list(o.stretchCompanies, 60, 6, [...listed, ...companies]),
    groups,
  });
}

/** Roles, subjects and companies for a goal, written by the setup chat's AI provider. */
export async function suggestForGoal(
  userId: Types.ObjectId,
  input: SetupSuggestRequest,
  ai: AiService,
  now = new Date(),
): Promise<CareerSuggestions> {
  const writer = ai.setupWriter;
  if (!writer) throw unavailable('Suggestions need an AI provider on the server.');
  await assertWithinSetupLimit(userId, ai.setupDailyLimit, now, 'setup_suggest');
  return runSuggest(writer, input);
}

/** The suggestion call itself, without the database (tests call this with a fake writer). */
export async function runSuggest(
  writer: JsonWriter,
  input: SetupSuggestRequest,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<CareerSuggestions> {
  let raw: unknown;
  try {
    raw = await withOneRetry(
      () =>
        writer.generateJson({
          system: SUGGEST_SYSTEM_PROMPT,
          user: buildSuggestPrompt(input),
          schemaName: 'goal_suggestions',
          schema: SUGGEST_SCHEMA as unknown as Record<string, unknown>,
          maxTokens: 2500,
          reasoningEffort: 'low',
        }),
      sleep,
    );
  } catch (err) {
    throw setupChatError(err, writer.label, writer.provider);
  }
  return normalizeSuggestions(raw, input.companies);
}
