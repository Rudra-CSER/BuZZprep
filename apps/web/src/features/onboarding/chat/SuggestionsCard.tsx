import { getTemplate, type CareerSuggestions, type SetupFacts } from '@buzzprep/shared';
import { Check, Plus, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { SuggestChip, SuggestRow } from '../suggestions/SuggestChip';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const toggle = (list: string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

/**
 * In the chat, once the goal is known: roles, companies and (for a career switch or a new
 * skill) subjects with topics, suggested for that goal. The person ticks what fits; nothing
 * changes until they add it.
 */
export function SuggestionsCard({
  data,
  facts,
  onAdd,
  onDismiss,
}: {
  data: CareerSuggestions;
  facts: SetupFacts;
  onAdd: (picks: {
    role: string | null;
    companies: string[];
    stretchCompanies: string[];
    subjects: CareerSuggestions['subjects'];
    groups: CareerSuggestions['groups'];
  }) => void;
  onDismiss: () => void;
}) {
  const [role, setRole] = useState<string | null>(null);
  const [companies, setCompanies] = useState<string[]>([]);
  const [stretch, setStretch] = useState<string[]>([]);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [groups, setGroups] = useState<string[]>([]);

  const template = facts.templateKey ? getTemplate(facts.templateKey) : null;
  // Specific subjects matter where the template has only a placeholder ("Core skills").
  const showSubjects = !!template && (!!template.genericTrack || template.tracks.length === 0);
  const listed = [...(facts.targetCompanies ?? []), ...(facts.stretchCompanies ?? [])];
  const fresh = (list: string[]) => list.filter((c) => !listed.some((l) => same(l, c)));
  const roles = data.roles.filter((r) => !facts.targetRole || !same(r, facts.targetRole));
  const count =
    (role ? 1 : 0) + companies.length + stretch.length + subjects.length + groups.length;

  return (
    <section
      aria-label={`Suggestions for ${data.field}`}
      className="grid min-w-0 grid-cols-1 gap-4 rounded-[16px] border bg-card px-4 py-4"
    >
      <div>
        <h2 className="flex items-center gap-2 text-[16px] font-semibold">
          <Sparkles aria-hidden className="size-4 text-primary" /> Ideas for{' '}
          {data.field.toLowerCase()}
        </h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Tap what fits. Nothing is added until you press Add.
        </p>
      </div>

      {roles.length > 0 && (
        <SuggestRow label="Role to aim for">
          {roles.map((r) => (
            <SuggestChip
              key={r}
              label={r}
              on={role === r}
              onToggle={() => setRole(role === r ? null : r)}
            />
          ))}
        </SuggestRow>
      )}
      {data.groups.map((g) => (
        <SuggestRow key={g.name} label={`${g.name} probably means`}>
          <SuggestChip
            label={g.companies.join(', ')}
            on={groups.includes(g.name)}
            onToggle={() => setGroups(toggle(groups, g.name))}
          />
        </SuggestRow>
      ))}
      {fresh(data.companies).length > 0 && (
        <SuggestRow label="Companies that hire for this">
          {fresh(data.companies).map((c) => (
            <SuggestChip
              key={c}
              label={c}
              on={companies.includes(c)}
              onToggle={() => setCompanies(toggle(companies, c))}
            />
          ))}
        </SuggestRow>
      )}
      {fresh(data.stretchCompanies).length > 0 && (
        <SuggestRow label="Reach for">
          {fresh(data.stretchCompanies).map((c) => (
            <SuggestChip
              key={c}
              label={c}
              on={stretch.includes(c)}
              onToggle={() => setStretch(toggle(stretch, c))}
            />
          ))}
        </SuggestRow>
      )}
      {showSubjects && data.subjects.length > 0 && (
        <div className="grid gap-2">
          <span className="text-[13px] font-medium text-muted-foreground">Subjects to study</span>
          <ul className="grid gap-2">
            {data.subjects.map((s) => {
              const on = subjects.includes(s.title);
              return (
                <li key={s.title}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => setSubjects(toggle(subjects, s.title))}
                    className={cn(
                      'flex w-full items-start gap-3 rounded-[12px] border px-3 py-2.5 text-left transition-colors',
                      on ? 'border-primary/40 bg-accent/60' : 'hover:bg-muted',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border',
                        on && 'border-primary bg-primary text-primary-foreground',
                      )}
                    >
                      {on ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-medium">{s.title}</span>
                      <span className="block text-[13px] leading-snug text-muted-foreground">
                        {s.topics.join(', ')}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          disabled={count === 0}
          onClick={() =>
            onAdd({
              role,
              companies,
              stretchCompanies: stretch,
              subjects: data.subjects.filter((s) => subjects.includes(s.title)),
              groups: data.groups.filter((g) => groups.includes(g.name)),
            })
          }
        >
          {count > 0 ? `Add ${count} to my plan` : 'Add to my plan'}
        </Button>
        <Button variant="ghost" onClick={onDismiss}>
          Not now
        </Button>
      </div>
    </section>
  );
}
