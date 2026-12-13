import { addSubjectTracks, getTemplate, removeSubjectTrack } from '@buzzprep/shared';
import { Check, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Answers, Update } from '../types';
import { suggestionsFit, suggestRequestFrom, useGoalSuggestions } from './goal-suggestions';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Subjects step: subjects suggested for the goal, each with real topics. Adding one makes it a
 * track of its own (and turns off a general placeholder like "Core skills").
 */
export function SubjectSuggestionsPanel({ a, u }: { a: Answers; u: Update }) {
  const ctx = useGoalSuggestions();
  if (!ctx?.available) return null;
  const request = suggestRequestFrom(a);
  const canAsk = !!(request.goal || request.targetRole || request.skillName);
  const { state } = ctx;
  const fits = suggestionsFit(state, request);
  const hasData = state.status === 'ready' && !!state.data;
  const focus = request.targetRole || request.skillName || request.goal || '';
  const template = getTemplate(a.templateKey);
  const subjects = hasData ? (state.data?.subjects ?? []) : [];

  if (state.status === 'idle' || (!fits && !hasData && state.status !== 'loading')) {
    if (!canAsk) return null;
    return (
      <Button variant="tinted" className="w-fit" onClick={() => ctx.load(request)}>
        <Sparkles /> Suggest subjects for {focus}
      </Button>
    );
  }
  if (state.status === 'loading') {
    return (
      <p className="flex items-center gap-2 text-[14px] text-muted-foreground" aria-live="polite">
        <Sparkles aria-hidden className="size-4 animate-pulse text-primary" />
        Finding subjects for {focus}…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="grid gap-2 rounded-[12px] border border-destructive/30 bg-destructive/5 px-4 py-3">
        <p className="text-[14px] text-destructive">{state.error}</p>
        <Button size="sm" variant="outline" className="w-fit" onClick={() => ctx.load(request)}>
          <RotateCcw /> Try again
        </Button>
      </div>
    );
  }
  if (subjects.length === 0) {
    if (fits || !canAsk) return null;
    return (
      <Button variant="tinted" className="w-fit" onClick={() => ctx.load(request)}>
        <Sparkles /> Suggest subjects for {focus}
      </Button>
    );
  }

  const added = (title: string) => a.tracks.some((t) => same(t.title, title));
  const allAdded = subjects.every((s) => added(s.title));
  const placeholder = template.tracks.find((t) => t.ref === template.genericTrack)?.title;
  return (
    <section
      aria-label="Suggested subjects"
      className="grid min-w-0 grid-cols-1 gap-3 rounded-[14px] border bg-card px-4 py-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold">
            <Sparkles aria-hidden className="size-4 text-primary" />
            {template.genericTrack ? 'Suggested for' : 'More subjects for'}{' '}
            {(state.data?.field || request.targetRole || '').toLowerCase()}
          </h3>
          {placeholder && (
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              They replace the general “{placeholder}” subject, with real topics to track.
            </p>
          )}
        </div>
        {!fits && canAsk ? (
          <Button size="sm" variant="ghost" onClick={() => ctx.load(request)}>
            Suggest for “{focus}”
          </Button>
        ) : (
          !allAdded && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => u({ tracks: addSubjectTracks(a.tracks, subjects, a.templateKey) })}
            >
              Add all
            </Button>
          )
        )}
      </div>
      <ul className="divide-y">
        {subjects.map((s) => {
          const on = added(s.title);
          return (
            <li key={s.title} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-medium">{s.title}</p>
                <p className="truncate text-[13px] text-muted-foreground">{s.topics.join(', ')}</p>
              </div>
              <Button
                size="sm"
                variant={on ? 'secondary' : 'outline'}
                aria-pressed={on}
                onClick={() =>
                  u({
                    tracks: on
                      ? removeSubjectTrack(a.tracks, s.title, a.templateKey)
                      : addSubjectTracks(a.tracks, [s], a.templateKey),
                  })
                }
              >
                {on ? <Check /> : <Plus />} {on ? 'Added' : 'Add'}
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
