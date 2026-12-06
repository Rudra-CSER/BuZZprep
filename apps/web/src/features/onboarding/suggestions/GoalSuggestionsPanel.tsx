import { expandCompanyGroup, getTemplate, toggleCompany } from '@buzzprep/shared';
import { RotateCcw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Answers, Update } from '../types';
import { requestKey, suggestRequestFrom, useGoalSuggestions } from './goal-suggestions';
import { SuggestChip, SuggestRow } from './SuggestChip';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Goal step: roles and companies suggested for the goal and target role the person typed
 * ("Switch careers" + "Cyber security"). Each chip adds or removes one thing; nothing changes
 * on its own.
 */
export function GoalSuggestionsPanel({ a, u }: { a: Answers; u: Update }) {
  const ctx = useGoalSuggestions();
  if (!ctx?.available) return null;
  const request = suggestRequestFrom(a);
  const canAsk = !!(request.goal || request.targetRole);
  const { state } = ctx;
  const current = state.key === requestKey(request);
  const target = a.goal.targetCompanies ?? [];
  const stretch = a.goal.stretchCompanies ?? [];
  const setGoal = (patch: Partial<Answers['goal']>) => u({ goal: { ...a.goal, ...patch } });

  if (!current || state.status === 'idle') {
    return (
      <div className="grid gap-1.5">
        <Button
          variant="tinted"
          onClick={() => ctx.load(request)}
          disabled={!canAsk || state.status === 'loading'}
          className="w-fit"
        >
          <Sparkles /> {state.key ? 'Suggest again for this goal' : 'Suggest roles and companies'}
        </Button>
        <p className="text-[13px] text-muted-foreground">
          {canAsk
            ? 'Based on your goal and target role. You pick what to keep.'
            : 'Write your goal or a target role first.'}
        </p>
      </div>
    );
  }
  if (state.status === 'loading') {
    return (
      <p className="flex items-center gap-2 text-[14px] text-muted-foreground" aria-live="polite">
        <Sparkles aria-hidden className="size-4 animate-pulse text-primary" />
        Finding roles and companies for {request.targetRole || request.goal}…
      </p>
    );
  }
  if (state.status === 'error' || !state.data) {
    return (
      <div className="grid gap-2 rounded-[12px] border border-destructive/30 bg-destructive/5 px-4 py-3">
        <p className="text-[14px] text-destructive">{state.error}</p>
        <Button size="sm" variant="outline" className="w-fit" onClick={() => ctx.load(request)}>
          <RotateCcw /> Try again
        </Button>
      </div>
    );
  }

  const s = state.data;
  if (!s.field) {
    return (
      <p className="text-[14px] text-muted-foreground">
        No suggestions for that goal. Try naming a role or field, like “SOC analyst” or “Data
        science”.
      </p>
    );
  }
  const subjectsLater = s.subjects.length > 0;
  const template = getTemplate(a.templateKey);
  const placeholder = template.tracks.find((t) => t.ref === template.genericTrack)?.title;
  return (
    <section
      aria-label={`Suggestions for ${s.field}`}
      className="grid min-w-0 grid-cols-1 gap-4 rounded-[14px] border bg-card px-4 py-4"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="flex items-center gap-2 text-[15px] font-semibold">
          <Sparkles aria-hidden className="size-4 text-primary" /> For {s.field.toLowerCase()}
        </h3>
        <button
          type="button"
          onClick={() => ctx.load(request)}
          className="text-[13px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          Suggest again
        </button>
      </div>
      {s.goalTitle && !same(s.goalTitle, a.goal.title) && (
        <SuggestRow label="Goal">
          <SuggestChip
            label={s.goalTitle}
            on={false}
            onToggle={() => setGoal({ title: s.goalTitle })}
          />
        </SuggestRow>
      )}
      {s.roles.length > 0 && (
        <SuggestRow label="Roles to aim for">
          {s.roles.map((role) => (
            <SuggestChip
              key={role}
              label={role}
              on={!!a.goal.targetRole && same(role, a.goal.targetRole)}
              onToggle={() =>
                setGoal({
                  targetRole: a.goal.targetRole && same(role, a.goal.targetRole) ? null : role,
                })
              }
            />
          ))}
        </SuggestRow>
      )}
      {s.groups.map((g) => (
        <div key={g.name} className="grid gap-2 rounded-[10px] bg-muted px-3 py-2.5 text-[14px]">
          <p>
            <span className="font-medium">{g.name}</span> probably means {g.companies.join(', ')}.
          </p>
          <Button
            size="sm"
            variant="outline"
            className="w-fit"
            onClick={() =>
              setGoal({
                targetCompanies: expandCompanyGroup(target, g),
                stretchCompanies: expandCompanyGroup(stretch, g),
              })
            }
          >
            Add them one by one
          </Button>
        </div>
      ))}
      {s.companies.length > 0 && (
        <SuggestRow label="Companies that hire for this">
          {s.companies.map((c) => (
            <SuggestChip
              key={c}
              label={c}
              on={target.some((x) => same(x, c))}
              onToggle={() => setGoal({ targetCompanies: toggleCompany(target, c) })}
            />
          ))}
        </SuggestRow>
      )}
      {s.stretchCompanies.length > 0 && (
        <SuggestRow label="Reach for">
          {s.stretchCompanies.map((c) => (
            <SuggestChip
              key={c}
              label={c}
              on={stretch.some((x) => same(x, c))}
              onToggle={() => setGoal({ stretchCompanies: toggleCompany(stretch, c) })}
            />
          ))}
        </SuggestRow>
      )}
      {subjectsLater && (
        <p className="text-[13px] text-muted-foreground">
          {s.subjects.length} subjects to study are suggested too: add them in “What will you
          learn?”
          {placeholder ? `, in place of the general “${placeholder}” subject.` : '.'}
        </p>
      )}
    </section>
  );
}
