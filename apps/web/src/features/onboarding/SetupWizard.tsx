import { defaultAnswers, logicalDateOf } from '@buzzprep/shared';
import { ChevronLeft, MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { Logo } from '@/components/Logo';
import { StatusBarBackdrop } from '@/components/StatusBarBackdrop';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress-bar';
import { browserTimeZone } from '@/lib/format';
import { useSavedAnswers } from './api';
import { STEPS } from './steps';
import { GoalSuggestionsProvider } from './suggestions/GoalSuggestionsProvider';
import type { Answers, Update } from './types';
import { useFinishSetup } from './useFinishSetup';

/**
 * Step-by-step setup: ten short forms. Used when the setup chat is off, or when someone prefers
 * forms (then it starts from what the chat already learned).
 */
export function SetupWizard({
  initial,
  onSwitchToChat,
}: {
  /** Answers to start from (e.g. what the chat collected); otherwise the saved or default ones. */
  initial?: Answers | null;
  onSwitchToChat?: () => void;
}) {
  const [answers, setAnswers] = useState<Answers>(() => {
    if (initial) return initial;
    const tz = browserTimeZone();
    const today = logicalDateOf(Date.now(), { zone: tz, dayBoundaryMinutes: 240 });
    return defaultAnswers('sde_interview', { timezone: tz, today });
  });
  const [step, setStep] = useState(0);
  const { finish, busy } = useFinishSetup();
  const saved = useSavedAnswers();
  const [restored, setRestored] = useState(!!initial);
  if (!restored && saved.data) {
    setRestored(true);
    if (saved.data.answers) setAnswers(saved.data.answers);
  }

  const update: Update = (patch) => setAnswers((a) => ({ ...a, ...patch }));
  const current = STEPS[step]!;
  const last = step === STEPS.length - 1;
  const blocker = current.blocker?.(answers) ?? null;

  return (
    <div className="flex min-h-dvh flex-col safe-top">
      <StatusBarBackdrop />
      <header className="mx-auto grid w-full max-w-xl gap-3 px-5 pt-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Logo className="size-7 rounded-[8px]" />
            <span className="text-[15px] font-semibold">Set up buZZprep</span>
          </div>
          <span className="text-[13px] text-muted-foreground tabular">
            Step {step + 1} of {STEPS.length}
          </span>
        </div>
        <ProgressBar
          value={((step + 1) / STEPS.length) * 100}
          label="Setup progress"
          className="h-1"
        />
        {onSwitchToChat && (
          <button
            type="button"
            onClick={onSwitchToChat}
            className="flex w-fit items-center gap-1.5 text-[14px] text-primary underline-offset-4 hover:underline"
          >
            <MessageCircle className="size-4" aria-hidden /> Back to the chat
          </button>
        )}
      </header>

      <main className="mx-auto w-full max-w-xl flex-1 px-5 pb-8 pt-7">
        <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.01em]">
          {current.title}
        </h1>
        <p className="mt-1.5 text-[15px] text-muted-foreground">{current.description}</p>
        <GoalSuggestionsProvider>
          <div className="mt-7 grid gap-6">{current.render(answers, update)}</div>
        </GoalSuggestionsProvider>
      </main>

      <footer className="sticky bottom-0 border-t bg-background/92 backdrop-blur-xl safe-bottom">
        <div className="mx-auto flex w-full max-w-xl items-center gap-2 px-5 py-3">
          {step > 0 && (
            <Button variant="ghost" size="lg" onClick={() => setStep((s) => s - 1)}>
              <ChevronLeft /> Back
            </Button>
          )}
          <div className="flex-1 text-right text-[13px] text-destructive">{blocker}</div>
          {last ? (
            <Button size="lg" onClick={() => void finish(answers)} disabled={busy || !!blocker}>
              {busy ? 'Creating your plan…' : 'Create my plan'}
            </Button>
          ) : (
            <Button size="lg" onClick={() => setStep((s) => s + 1)} disabled={!!blocker}>
              Continue
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}
