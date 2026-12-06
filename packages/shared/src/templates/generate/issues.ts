import { WEEKDAY_SHORT, WEEKDAYS, type Weekday } from '../../constants';
import { formatDuration, formatTimeLabel, type LocalTime } from '../../time';

/**
 * Things the generator could not do exactly as asked. They are not errors: the plan is still
 * valid. The setup chat asks the user about them, and the review step lists them.
 */
export type PlanIssue =
  /** Less study time fits on these days than was asked for. */
  | {
      kind: 'study_shortfall';
      scope: 'weekday' | 'weekend';
      days: Weekday[];
      requestedMinutes: number;
      placedMinutes: number;
    }
  /** Mornings were preferred, but there is too little time before getting ready for work. */
  | { kind: 'morning_too_short'; days: Weekday[]; availableMinutes: number }
  /** No free slot for an exercise session on these (chosen) days. */
  | { kind: 'exercise_no_room'; days: Weekday[]; activity: string; minutes: number }
  /** Fewer exercise sessions fit in the week than were asked for (`days`: where they fit). */
  | {
      kind: 'exercise_short';
      days: Weekday[];
      activity: string;
      requested: number;
      placed: number;
      minutes: number;
    }
  /** A fixed exercise time falls before waking up or after wind-down; not scheduled. */
  | { kind: 'exercise_outside_day'; days: Weekday[]; activity: string; time: LocalTime }
  /** A fixed exercise time overlaps something else; scheduled anyway. */
  | { kind: 'exercise_clash'; days: Weekday[]; activity: string; time: LocalTime; with: string[] }
  /** The target sleep window is very short. */
  | { kind: 'short_sleep'; minutes: number };

/** "Mon–Fri", "Mon, Wed, Fri", "Sat & Sun", "every day". */
export function formatDayList(days: readonly Weekday[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return 'every day';
  if (sorted.length === 0) return 'no days';
  const runs: Weekday[][] = [];
  for (const d of sorted) {
    const last = runs.at(-1);
    if (last && last.at(-1)! + 1 === d) last.push(d);
    else runs.push([d]);
  }
  const parts = runs.flatMap((run) =>
    run.length >= 3
      ? [`${WEEKDAY_SHORT[run[0]!]}–${WEEKDAY_SHORT[run.at(-1)!]}`]
      : run.map((d) => WEEKDAY_SHORT[d]),
  );
  return parts.length === 2 ? parts.join(' & ') : parts.join(', ');
}

/** One plain sentence per issue, for the review list and the setup chat. */
export function describeIssue(issue: PlanIssue): string {
  switch (issue.kind) {
    case 'study_shortfall':
      return `Only ${formatDuration(issue.placedMinutes)} of the ${formatDuration(
        issue.requestedMinutes,
      )} ${issue.scope === 'weekday' ? 'daily' : 'weekend'} study time fits on ${formatDayList(
        issue.days,
      )}.`;
    case 'morning_too_short':
      return `Mornings leave only ${formatDuration(
        issue.availableMinutes,
      )} before you get ready on ${formatDayList(issue.days)}, so studying moved to the evening.`;
    case 'exercise_no_room':
      return `There’s no free ${formatDuration(issue.minutes)} slot for ${issue.activity} on ${formatDayList(
        issue.days,
      )}, so it isn’t scheduled there.`;
    case 'exercise_short':
      return issue.placed === 0
        ? `There’s no free ${formatDuration(issue.minutes)} slot for ${issue.activity} on any day, so it isn’t scheduled.`
        : `Only ${issue.placed} of the ${issue.requested} weekly ${issue.activity} sessions fit (${formatDayList(
            issue.days,
          )}).`;
    case 'exercise_outside_day':
      return `${issue.activity} at ${formatTimeLabel(issue.time)} is outside your waking hours on ${formatDayList(
        issue.days,
      )}, so it isn’t scheduled.`;
    case 'exercise_clash':
      return `${issue.activity} at ${formatTimeLabel(issue.time)} overlaps ${issue.with.join(
        ' and ',
      )} on ${formatDayList(issue.days)}.`;
    case 'short_sleep':
      return `Your target sleep is only ${formatDuration(issue.minutes)} a night.`;
  }
}

/** Merge issues of the same kind and details that were found day by day. */
export function mergeIssues(issues: PlanIssue[]): PlanIssue[] {
  const out: PlanIssue[] = [];
  const keyOf = (i: PlanIssue) => {
    const { days: _days, ...rest } = i as PlanIssue & { days?: Weekday[] };
    return JSON.stringify(rest);
  };
  for (const issue of issues) {
    if (!('days' in issue)) {
      if (!out.some((o) => keyOf(o) === keyOf(issue))) out.push(issue);
      continue;
    }
    const same = out.find((o) => 'days' in o && keyOf(o) === keyOf(issue)) as
      (PlanIssue & { days: Weekday[] }) | undefined;
    if (same) same.days = WEEKDAYS.filter((d) => same.days.includes(d) || issue.days.includes(d));
    else out.push({ ...issue, days: [...issue.days] });
  }
  return out;
}
