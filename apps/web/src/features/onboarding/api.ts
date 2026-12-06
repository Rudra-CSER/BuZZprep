import type {
  CareerSuggestions,
  LocalDate,
  OnboardingAnswersInput,
  SetupFacts,
  SetupField,
  SetupTopic,
  TemplateKey,
} from '@buzzprep/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';

/** Answers saved by an earlier run of setup, so re-running it starts from them. */
export function useSavedAnswers() {
  return useQuery({
    queryKey: ['onboarding-answers'],
    queryFn: () => api<{ answers: OnboardingAnswersInput | null }>('/v1/onboarding/answers'),
    staleTime: Infinity,
  });
}

/** Saves the answers and generates the plan, schedule and reminders from them. */
export function completeOnboarding(answers: OnboardingAnswersInput) {
  return api('/v1/onboarding/complete', { method: 'POST', body: { answers } });
}

export interface SetupAssistant {
  available: boolean;
  /** Who reads the answers (e.g. "Anthropic"), for the privacy note. */
  provider: string | null;
  model: string | null;
  /** The facts behind the user's current setup, when there is one. */
  savedFacts: SetupFacts | null;
  /** Topics of the user's own subjects in that setup, by title. */
  savedSubjectTopics: Record<string, string[]>;
}

/** Whether the setup chat is on for this server. */
export function useSetupAssistant() {
  return useQuery({
    queryKey: ['setup-assistant'],
    queryFn: () => api<SetupAssistant>('/v1/onboarding/assistant'),
    staleTime: Infinity,
    retry: 1,
  });
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  /** Assistant messages: the fields the question asked for (sent back, so a short answer is understood). */
  asks?: SetupField[];
}

export interface SetupTurn {
  reply: string;
  quickReplies: string[];
  facts: SetupFacts;
  missing: SetupTopic[];
  done: boolean;
  asks: SetupField[];
}

/** One chat turn: the server reads the latest message in context and returns what it learned. */
export function sendSetupTurn(body: {
  messages: ChatMessage[];
  facts: SetupFacts;
  timezone: string;
  today: LocalDate;
}) {
  return api<SetupTurn>('/v1/onboarding/chat', { method: 'POST', body });
}

export interface SuggestRequest {
  templateKey?: TemplateKey;
  goal?: string;
  targetRole?: string;
  skillName?: string;
  companies: string[];
  timezone: string;
}

/** Roles, subjects and companies for a goal, from the server's AI provider. */
export function fetchGoalSuggestions(body: SuggestRequest) {
  return api<CareerSuggestions>('/v1/onboarding/suggest', { method: 'POST', body });
}
