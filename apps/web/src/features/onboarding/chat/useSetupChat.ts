import {
  applySuggestionPicks,
  careerSuggestionsSchema,
  logicalDateOf,
  missingSetupTopics,
  sanitizeSetupFacts,
  setupConflicts,
  SETUP_FIELD_KEYS,
  SETUP_TOPICS,
  type CareerSuggestions,
  type SetupFacts,
  type SetupField,
  type SetupTopic,
  type SuggestionPicks,
  type TemplateKey,
} from '@buzzprep/shared';
import { useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { browserTimeZone } from '@/lib/format';
import { fetchGoalSuggestions, sendSetupTurn, type ChatMessage, type SuggestRequest } from '../api';
import { requestKey } from '../suggestions/goal-suggestions';

export interface ChatState {
  messages: ChatMessage[];
  facts: SetupFacts;
  missing: SetupTopic[];
  done: boolean;
  quickReplies: string[];
  /** Topics of subjects the person added from suggestions (facts only hold titles). */
  subjectTopics: Record<string, string[]>;
  /** Suggestions for the goal: offered once, then taken (some of) or dismissed. */
  suggestions: {
    key: string;
    /** The kind of plan they were for: only a different one brings a new card. */
    templateKey: TemplateKey | null;
    data: CareerSuggestions;
    status: 'open' | 'used' | 'dismissed';
  } | null;
}

const FIELD_KEYS = new Set<string>(SETUP_FIELD_KEYS);

/** What to ask suggestions for, once the goal (and for a career switch, the field) is known. */
function suggestRequest(f: SetupFacts, timezone: string): SuggestRequest | null {
  if (!f.templateKey) return null;
  // The role (or skill) when known; else the goal's own words, so ideas come from the first
  // keywords the person gives ("cyber security"), without waiting for a role.
  const focus = f.targetRole ?? f.skillName;
  if (!focus && !f.goalTitle?.trim()) return null;
  return {
    templateKey: f.templateKey,
    // One request per goal: the role (or skill) when known, else the goal's title.
    goal: focus ? undefined : f.goalTitle,
    targetRole: f.targetRole,
    skillName: f.skillName,
    companies: [...(f.targetCompanies ?? []), ...(f.stretchCompanies ?? [])],
    timezone: f.timezone ?? timezone,
  };
}

/** Today's logical date in a zone (called when sending, never while rendering). */
const todayIn = (zone: string) => logicalDateOf(Date.now(), { zone, dayBoundaryMinutes: 240 });
const msFromNow = (ms: number) => Date.now() + ms;

/** The conversation is kept on this device only, so a reload or an app switch doesn't lose it. */
const storageKey = (userId: string) => `buzzprep.setup-chat.v1:${userId}`;

function load(userId: string): ChatState | null {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Partial<ChatState>;
    const messages = (Array.isArray(r.messages) ? r.messages : []).flatMap((m): ChatMessage[] => {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.text !== 'string') {
        return [];
      }
      const asks = Array.isArray(m.asks)
        ? m.asks.filter((k): k is SetupField => typeof k === 'string' && FIELD_KEYS.has(k))
        : undefined;
      return [{ role: m.role, text: m.text, ...(asks ? { asks } : {}) }];
    });
    if (messages.length === 0) return null;
    const facts = sanitizeSetupFacts(r.facts);
    const topics: Record<string, string[]> = {};
    for (const [title, list] of Object.entries(r.subjectTopics ?? {})) {
      if (Array.isArray(list)) topics[title] = list.filter((t) => typeof t === 'string');
    }
    const parsed = careerSuggestionsSchema.safeParse(r.suggestions?.data);
    return withProgress({
      messages,
      facts,
      missing: [],
      done: false,
      quickReplies: Array.isArray(r.quickReplies)
        ? r.quickReplies.filter((q): q is string => typeof q === 'string').slice(0, 4)
        : [],
      subjectTopics: topics,
      suggestions:
        parsed.success && typeof r.suggestions?.key === 'string'
          ? {
              key: r.suggestions.key,
              templateKey: r.suggestions.templateKey ?? facts.templateKey ?? null,
              data: parsed.data,
              status: r.suggestions.status === 'open' ? 'open' : 'used',
            }
          : null,
    });
  } catch {
    return null;
  }
}

function save(userId: string, state: ChatState) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(state));
  } catch {
    // Private mode or full storage: the chat still works, it just won't survive a reload.
  }
}

/** Progress comes from the facts themselves, the same way the server decides it. */
function withProgress(state: ChatState): ChatState {
  const missing = missingSetupTopics(state.facts).map((m) => m.topic);
  return {
    ...state,
    missing,
    done: missing.length === 0 && setupConflicts(state.facts).length === 0,
  };
}

function greeting(
  name: string,
  saved: SetupFacts | null,
  savedTopics: Record<string, string[]> = {},
): ChatState {
  const first = name.trim().split(/\s+/)[0] || 'there';
  if (saved && missingSetupTopics(saved).length === 0) {
    return withProgress({
      subjectTopics: savedTopics,
      suggestions: null,
      messages: [
        {
          role: 'assistant',
          text: `Welcome back, ${first}. I’ve loaded the setup you have now; the plan it builds is below. What would you like to change?`,
          asks: [],
        },
      ],
      facts: saved,
      missing: [],
      done: true,
      quickReplies: ['My work hours changed', 'Different study time', 'Change my exercise'],
    });
  }
  return {
    messages: [
      {
        role: 'assistant',
        text: `Hi ${first}! I’ll build your plan from a few questions. Answer in your own words, or say “skip” if you’re not sure. What are you preparing for?`,
        asks: ['templateKey'],
      },
    ],
    facts: {},
    missing: [...SETUP_TOPICS],
    done: false,
    quickReplies: ['SDE interviews', 'GATE CSE', 'Learn a new skill', 'Switch careers'],
    subjectTopics: {},
    suggestions: null,
  };
}

/** State and sending for the setup chat. */
export function useSetupChat({
  userId,
  name,
  savedFacts,
  savedSubjectTopics,
}: {
  userId: string;
  name: string;
  savedFacts: SetupFacts | null;
  savedSubjectTopics?: Record<string, string[]>;
}) {
  const [timezone] = useState(browserTimeZone);
  const [state, setState] = useState<ChatState>(
    () => load(userId) ?? greeting(name, savedFacts, savedSubjectTopics),
  );
  /** The suggestions request in flight or failed (shown under the conversation). */
  const [suggesting, setSuggesting] = useState<{
    key: string;
    status: 'loading' | 'error' | 'empty';
    error?: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** When a busy provider frees up, the turn is retried once on its own (ms timestamp). */
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const autoRetried = useRef(new Set<number>());
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The latest state, for work that finishes after a re-render (a turn, a suggestions request).
  const stateRef = useRef(state);
  const suggestingRef = useRef(suggesting);
  useEffect(() => {
    stateRef.current = state;
    suggestingRef.current = suggesting;
  }, [state, suggesting]);

  useEffect(() => save(userId, state), [userId, state]);
  useEffect(() => () => clearTimeout(retryTimer.current ?? undefined), []);

  // Count down to the automatic retry.
  useEffect(() => {
    if (retryAt === null) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [retryAt]);

  const cancelAutoRetry = () => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = null;
    setRetryAt(null);
  };

  const ask = async (messages: ChatMessage[], facts: SetupFacts) => {
    cancelAutoRetry();
    setPending(true);
    setError(null);
    try {
      const zone = facts.timezone ?? timezone;
      const turn = await sendSetupTurn({
        messages: messages.slice(-100),
        facts,
        timezone,
        today: todayIn(zone),
      });
      setState((s) => ({
        ...s,
        messages: [...messages, { role: 'assistant', text: turn.reply, asks: turn.asks ?? [] }],
        facts: turn.facts,
        missing: turn.missing,
        done: turn.done,
        quickReplies: turn.quickReplies,
      }));
      suggestFor(turn.facts);
    } catch (err) {
      setError(errorMessage(err));
      // The provider's per-minute limit: wait as long as it says, then try once more by itself.
      const details = err instanceof ApiError && err.code === 'ai_busy' ? err.details : undefined;
      const seconds = (details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
      if (
        typeof seconds === 'number' &&
        seconds <= 90 &&
        !autoRetried.current.has(messages.length)
      ) {
        autoRetried.current.add(messages.length);
        setRetryAt(msFromNow(seconds * 1000));
        setNow(msFromNow(0));
        retryTimer.current = setTimeout(() => void ask(messages, facts), seconds * 1000);
      }
    } finally {
      setPending(false);
    }
  };

  /**
   * Suggestions for the goal, in the background (the chat goes on meanwhile): once per goal. A
   * card the person used or dismissed doesn't come back unless the kind of plan changes, so
   * picking a role from it, or the role being reworded, doesn't bring the same card again.
   */
  const suggestFor = (facts: SetupFacts, force = false) => {
    const request = suggestRequest(facts, timezone);
    if (!request) return;
    const key = requestKey(request);
    const shown = stateRef.current.suggestions;
    if (!force) {
      if (suggestingRef.current?.key === key) return;
      if (shown?.key === key) return;
      if (shown && shown.status !== 'open' && shown.templateKey === (request.templateKey ?? null)) {
        return;
      }
      // A role the card already offered needs no new card (and no new AI call).
      const role = request.targetRole?.trim().toLowerCase();
      if (
        role &&
        shown?.templateKey === (request.templateKey ?? null) &&
        shown.data.roles.some((r) => r.trim().toLowerCase() === role)
      ) {
        return;
      }
    }
    const pending = { key, status: 'loading' as const };
    suggestingRef.current = pending;
    setSuggesting(pending);
    fetchGoalSuggestions(request).then(
      (data) => {
        // Nothing for vague words: say so, so the person knows to name a role or field.
        const empty = data.field ? null : { key, status: 'empty' as const };
        suggestingRef.current = empty;
        setSuggesting(empty);
        setState((s) => ({
          ...s,
          suggestions: data.field
            ? { key, templateKey: request.templateKey ?? null, data, status: 'open' }
            : s.suggestions,
        }));
      },
      (err: unknown) => {
        const failed = { key, status: 'error' as const, error: errorMessage(err) };
        suggestingRef.current = failed;
        setSuggesting(failed);
      },
    );
  };

  /** Take what the person picked from the suggestions. */
  const takeSuggestions = (picks: SuggestionPicks) => {
    setState((s) => {
      const facts = applySuggestionPicks(s.facts, picks);
      const request = suggestRequest(facts, timezone);
      return withProgress({
        ...s,
        facts,
        subjectTopics: {
          ...s.subjectTopics,
          ...Object.fromEntries(picks.subjects.map((x) => [x.title, x.topics])),
        },
        // A role picked here is the same goal: keep the card's key in step with it.
        suggestions: s.suggestions && {
          ...s.suggestions,
          key: request ? requestKey(request) : s.suggestions.key,
          status: 'used',
        },
      });
    });
  };

  const dismissSuggestions = () =>
    setState((s) => ({
      ...s,
      suggestions: s.suggestions && { ...s.suggestions, status: 'dismissed' },
    }));

  /** Send a reply; ignored while a turn is in flight. */
  const send = (text: string) => {
    const reply = text.trim().slice(0, 2000);
    if (!reply || pending) return false;
    const messages: ChatMessage[] = [...state.messages, { role: 'user', text: reply }];
    setState((s) => ({ ...s, messages, quickReplies: [] }));
    void ask(messages, state.facts);
    return true;
  };

  /** Ask again after a failed turn (the last message is the user's, unanswered). */
  const retry = () => {
    if (!pending && state.messages.at(-1)?.role === 'user') void ask(state.messages, state.facts);
  };

  const restart = () => {
    cancelAutoRetry();
    setError(null);
    suggestingRef.current = null;
    setSuggesting(null);
    setState(greeting(name, null));
  };

  const forget = () => {
    try {
      localStorage.removeItem(storageKey(userId));
    } catch {
      // Nothing to clean up.
    }
  };

  /** Seconds until the automatic retry, or null when none is scheduled. */
  const retryInSeconds = retryAt === null ? null : Math.max(0, Math.ceil((retryAt - now) / 1000));

  return {
    state,
    pending,
    error,
    retryInSeconds,
    timezone,
    suggesting,
    send,
    retry,
    restart,
    forget,
    retrySuggestions: () => suggestFor(state.facts, true),
    takeSuggestions,
    dismissSuggestions,
  };
}
