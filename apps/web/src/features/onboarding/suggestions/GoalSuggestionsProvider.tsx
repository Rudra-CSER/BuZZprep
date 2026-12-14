import { useCallback, useState, type ReactNode } from 'react';
import { errorMessage } from '@/api/client';
import { fetchGoalSuggestions, useSetupAssistant, type SuggestRequest } from '../api';
import { GoalSuggestionsContext, requestKey, type SuggestionsState } from './goal-suggestions';

/** Shares one set of suggestions between the goal step and the subjects step. */
export function GoalSuggestionsProvider({ children }: { children: ReactNode }) {
  const assistant = useSetupAssistant();
  const [state, setState] = useState<SuggestionsState>({
    key: null,
    request: null,
    status: 'idle',
    data: null,
    error: null,
  });
  const load = useCallback((request: SuggestRequest) => {
    const key = requestKey(request);
    setState({ key, request, status: 'loading', data: null, error: null });
    fetchGoalSuggestions(request).then(
      (data) => setState((s) => (s.key === key ? { ...s, status: 'ready', data, error: null } : s)),
      (err: unknown) =>
        setState((s) =>
          s.key === key ? { ...s, status: 'error', data: null, error: errorMessage(err) } : s,
        ),
    );
  }, []);
  return (
    <GoalSuggestionsContext.Provider
      value={{ available: assistant.data?.available === true, state, load }}
    >
      {children}
    </GoalSuggestionsContext.Provider>
  );
}
