import type { CareerSuggestions } from '@buzzprep/shared';
import { createContext, useContext } from 'react';
import { browserTimeZone } from '@/lib/format';
import type { SuggestRequest } from '../api';
import type { Answers } from '../types';

export interface SuggestionsState {
  /** Which goal the suggestions are for (see requestKey). */
  key: string | null;
  /** The request the suggestions were made for. */
  request: SuggestRequest | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: CareerSuggestions | null;
  error: string | null;
}

export interface SuggestionsApi {
  /** False when the server has no AI provider: the panels don't show. */
  available: boolean;
  state: SuggestionsState;
  load: (request: SuggestRequest) => void;
}

export const GoalSuggestionsContext = createContext<SuggestionsApi | null>(null);

export function useGoalSuggestions() {
  return useContext(GoalSuggestionsContext);
}

/** "Cyber Security", "cyber-security" and "cybersecurity" are the same goal. */
const sameWords = (s?: string) => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Same goal, same suggestions: companies don't count, so adding one doesn't refetch, and neither
 * do case, spaces or punctuation in the role.
 */
export const requestKey = (r: SuggestRequest) =>
  JSON.stringify([
    r.templateKey ?? '',
    sameWords(r.goal),
    sameWords(r.targetRole),
    sameWords(r.skillName),
  ]);

/** The suggestion request for the step-by-step answers. */
export function suggestRequestFrom(a: Answers): SuggestRequest {
  const skill = a.templateKey === 'new_skill' ? a.tracks.find((t) => t.ref === 'skill') : undefined;
  return {
    templateKey: a.templateKey,
    goal: a.goal.title.trim() || undefined,
    targetRole: a.goal.targetRole?.trim() || undefined,
    skillName: skill && skill.title !== 'New skill' ? skill.title : undefined,
    companies: [...(a.goal.targetCompanies ?? []), ...(a.goal.stretchCompanies ?? [])],
    timezone: a.timezone || browserTimeZone(),
  };
}

/**
 * Whether the suggestions on hand still fit the answers: the same goal, or one the person took
 * from the suggestions themselves (picking a suggested role mustn't make them disappear).
 */
export function suggestionsFit(state: SuggestionsState, request: SuggestRequest): boolean {
  if (state.key === requestKey(request)) return true;
  const was = state.request;
  if (state.status !== 'ready' || !state.data || !was) return false;
  if ((was.templateKey ?? '') !== (request.templateKey ?? '')) return false;
  if (sameWords(was.skillName) !== sameWords(request.skillName)) return false;
  const offered = new Set([...state.data.roles, state.data.goalTitle].map(sameWords));
  const ok = (before?: string, now?: string) =>
    !sameWords(now) || sameWords(now) === sameWords(before) || offered.has(sameWords(now));
  return ok(was.goal, request.goal) && ok(was.targetRole, request.targetRole);
}
