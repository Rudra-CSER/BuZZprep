import {
  answersFromSetupFacts,
  logicalDateOf,
  onboardingAnswersSchema,
  SETUP_TOPICS,
} from '@buzzprep/shared';
import { ArrowUp, ListChecks, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import type { User } from '@/api/types';
import { Logo } from '@/components/Logo';
import { StatusBarBackdrop } from '@/components/StatusBarBackdrop';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress-bar';
import { cn } from '@/lib/utils';
import type { SetupAssistant } from '../api';
import { PlanPreview } from '../PlanPreview';
import type { Answers } from '../types';
import { useFinishSetup } from '../useFinishSetup';
import { KnownFacts } from './KnownFacts';
import { SuggestionsCard } from './SuggestionsCard';
import { useSetupChat } from './useSetupChat';

/**
 * Setup as a conversation: the assistant asks one thing at a time, understands free-form
 * answers (and asks again when one doesn't fit), skips what it already knows, and shows the plan
 * to create or adjust once it has everything.
 */
export function SetupChat({
  user,
  assistant,
  onUseWizard,
}: {
  user: User;
  assistant: SetupAssistant;
  /** Switch to the step-by-step forms, starting from what the chat learned. */
  onUseWizard: (answers: Answers) => void;
}) {
  const chat = useSetupChat({
    userId: user.id,
    name: user.displayName,
    savedFacts: assistant.savedFacts,
    savedSubjectTopics: assistant.savedSubjectTopics,
  });
  const { finish, busy } = useFinishSetup(chat.forget);
  const { messages, facts, missing, done, quickReplies, subjectTopics, suggestions } = chat.state;
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const [today] = useState(() =>
    logicalDateOf(Date.now(), { zone: chat.timezone, dayBoundaryMinutes: 240 }),
  );
  const answersInput = useMemo(
    () => answersFromSetupFacts(facts, { timezone: chat.timezone, today }, subjectTopics),
    [facts, chat.timezone, today, subjectTopics],
  );
  const answers = useMemo(() => {
    const parsed = onboardingAnswersSchema.safeParse(answersInput);
    return parsed.success ? parsed.data : null;
  }, [answersInput]);

  // Keep the newest message in view. While chatting, scroll to the very end (so the sticky reply
  // box sits below the conversation, not over it); when the plan appears, start at the reply
  // that introduces it.
  const lastRef = useRef<HTMLLIElement>(null);
  const planShown = done && !chat.pending;
  useEffect(() => {
    if (planShown && messages.at(-1)?.role === 'assistant') {
      lastRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } else {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, planShown, chat.error]);

  // Grow the reply box with its text, up to about five lines.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`;
  }, [draft]);

  const submit = (text: string) => {
    if (chat.send(text)) setDraft('');
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit(draft);
    }
  };

  const known = SETUP_TOPICS.length - missing.length;
  const lastIsUser = messages.at(-1)?.role === 'user';

  return (
    <div className="flex min-h-dvh flex-col safe-top">
      <StatusBarBackdrop />
      <header className="sticky top-[var(--safe-top)] z-10 border-b bg-background/92 backdrop-blur-xl">
        <div className="mx-auto grid w-full max-w-xl gap-3 px-5 pb-3 pt-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Logo className="size-7 rounded-[8px]" />
              <span className="text-[15px] font-semibold">Set up buZZprep</span>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onUseWizard(answersInput)}>
              <ListChecks /> Step by step
            </Button>
          </div>
          <ProgressBar
            value={(known / SETUP_TOPICS.length) * 100}
            label="Setup progress"
            className="h-1"
          />
          <KnownFacts
            facts={facts}
            deviceZone={chat.timezone}
            known={known}
            total={SETUP_TOPICS.length}
            onRestart={() => {
              setDraft('');
              chat.restart();
            }}
          />
        </div>
      </header>

      <main className="mx-auto w-full max-w-xl flex-1 px-5 pb-8 pt-6">
        <ol aria-label="Setup conversation" role="log" aria-live="polite" className="grid gap-5">
          {messages.map((m, i) =>
            m.role === 'assistant' ? (
              <li
                key={i}
                ref={i === messages.length - 1 ? lastRef : undefined}
                className="flex scroll-mt-36 gap-3"
              >
                <Logo decorative className="mt-0.5 size-6 shrink-0 rounded-[7px]" />
                <p className="min-w-0 whitespace-pre-wrap font-serif text-[17px] leading-[1.45] tracking-[-0.005em]">
                  {m.text}
                </p>
              </li>
            ) : (
              <li key={i} className="flex justify-end pl-10">
                <p className="whitespace-pre-wrap rounded-[18px] rounded-br-[6px] bg-accent px-3.5 py-2 text-[16px] leading-snug text-accent-foreground">
                  <span className="sr-only">You: </span>
                  {m.text}
                </p>
              </li>
            ),
          )}
          {chat.pending && (
            <li className="flex gap-3" aria-label="The assistant is typing">
              <Logo decorative className="mt-0.5 size-6 shrink-0 rounded-[7px] opacity-60" />
              <span className="flex h-6 items-center gap-1">
                {[0, 1, 2].map((d) => (
                  <span
                    key={d}
                    className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60"
                    style={{ animationDelay: `${d * 160}ms` }}
                  />
                ))}
              </span>
            </li>
          )}
          {chat.error && lastIsUser && !chat.pending && (
            <li className="grid gap-2.5 rounded-[14px] border border-destructive/30 bg-destructive/5 px-4 py-3">
              <p className="text-[14px] text-destructive">{chat.error}</p>
              {chat.retryInSeconds !== null && (
                <p className="text-[14px] text-muted-foreground tabular" aria-live="polite">
                  Trying again in {chat.retryInSeconds} s…
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={chat.retry}>
                  <RotateCcw /> {chat.retryInSeconds !== null ? 'Try now' : 'Try again'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onUseWizard(answersInput)}>
                  Continue step by step
                </Button>
              </div>
            </li>
          )}
        </ol>

        {suggestions?.status === 'open' && (
          <div className="mt-6">
            <SuggestionsCard
              key={suggestions.key}
              data={suggestions.data}
              facts={facts}
              onAdd={(picks) => {
                chat.takeSuggestions(picks);
                toast.success('Added to your plan');
              }}
              onDismiss={chat.dismissSuggestions}
            />
          </div>
        )}
        {chat.suggesting && (
          <div className="mt-5 flex items-center gap-2 text-[14px] text-muted-foreground">
            <Sparkles
              aria-hidden
              className={cn(
                'size-4 text-primary',
                chat.suggesting.status === 'loading' && 'animate-pulse',
              )}
            />
            {chat.suggesting.status === 'loading' ? (
              <span aria-live="polite">Finding roles, companies and subjects for your goal…</span>
            ) : chat.suggesting.status === 'empty' ? (
              <span>No ideas for that goal yet. Name a role or field to get some.</span>
            ) : (
              <span>
                Couldn’t load suggestions.{' '}
                <button
                  type="button"
                  onClick={chat.retrySuggestions}
                  className="text-primary underline underline-offset-4"
                >
                  Try again
                </button>
              </span>
            )}
          </div>
        )}

        {planShown && answers && (
          <section aria-labelledby="plan-heading" className="mt-8 grid gap-4 border-t pt-6">
            <div>
              <h2 id="plan-heading" className="text-[22px] font-semibold tracking-[-0.01em]">
                Your plan
              </h2>
              <p className="mt-1 text-[14px] text-muted-foreground">
                Built from your answers. Ask for changes below, or adjust every detail step by step.
              </p>
            </div>
            <PlanPreview answers={answers} />
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                size="lg"
                onClick={() => void finish(answers)}
                disabled={busy}
                className="sm:flex-1"
              >
                {busy ? 'Creating your plan…' : 'Create my plan'}
              </Button>
              <Button size="lg" variant="outline" onClick={() => onUseWizard(answersInput)}>
                Edit step by step
              </Button>
            </div>
          </section>
        )}
      </main>

      <footer className="sticky bottom-0 border-t bg-background/92 backdrop-blur-xl safe-bottom">
        <div className="mx-auto grid w-full max-w-xl gap-2.5 px-5 py-3">
          {quickReplies.length > 0 && !chat.pending && (
            <div
              role="group"
              aria-label="Suggested replies"
              className="-mx-5 flex gap-2 overflow-x-auto px-5 [scrollbar-width:none]"
            >
              {quickReplies.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => submit(q)}
                  className="h-9 shrink-0 rounded-full border bg-card px-3.5 text-[14px] font-medium transition-colors hover:bg-muted"
                >
                  {q}
                </button>
              ))}
            </div>
          )}
          <form onSubmit={onSubmit} className="flex items-end gap-2">
            <label htmlFor="setup-reply" className="sr-only">
              Your answer
            </label>
            <textarea
              id="setup-reply"
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={2000}
              enterKeyHint="send"
              placeholder={done ? 'Ask for a change…' : 'Answer in your own words…'}
              className={cn(
                'min-h-11 w-full resize-none rounded-[12px] border border-input bg-card px-3.5 py-2.5 text-[16px] leading-snug placeholder:text-muted-foreground/70',
                'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25',
              )}
            />
            <Button
              type="submit"
              size="icon"
              aria-label="Send"
              disabled={!draft.trim() || chat.pending}
              className="size-11 shrink-0 rounded-[12px]"
            >
              <ArrowUp />
            </Button>
          </form>
          {assistant.provider && (
            <p className="text-[12px] leading-snug text-muted-foreground">
              Your replies go to {assistant.provider} to be understood. This chat is kept on this
              device until you create your plan; the server doesn’t store it.
            </p>
          )}
        </div>
      </footer>
    </div>
  );
}
