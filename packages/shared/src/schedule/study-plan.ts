import { DateTime } from 'luxon';
import { CATEGORY_META, type ScheduleMode } from '../constants';
import {
  addDays,
  diffDays,
  formatTime,
  fromLogicalMinutes,
  logicalDateTime,
  logicalDayEnd,
  type LocalDate,
  type LocalTime,
  type TimeContext,
} from '../time';
import { compareOccurrences, occurrenceInterval } from './expand';
import type { PomodoroChoice } from './pomodoro';
import { dailyRangeIntervals, freeGaps, type DailyRange, type Interval } from './slots';
import type { Occurrence } from './types';

/**
 * Study planning
 * --------------
 * The routine says how long you study each day. This module keeps the total honest when
 * days don't go to plan, without piling everything onto tomorrow:
 *
 * - Missed study (a skipped or short session) is paid back a little at a time: 15 minutes
 *   a day per missed day, never more than 30 extra minutes on one day, and forgiven after
 *   a week so an old slip can't follow you around.
 * - Vacation days are planned breaks: their study time is spread evenly over the days
 *   between the end of the vacation and the goal's deadline, so the deadline stays put.
 * - Light days (low energy or recovery mode, a vacation, or a journal energy of 1 or 2)
 *   take no extra time; what they leave undone joins the catch-up instead.
 * - A day can carry its own target ("2 hours tomorrow"), which replaces the routine's time.
 *
 * Everything is recomputed from the history each time, so editing an old session or
 * changing a mode simply produces a new plan. Pure functions, no I/O.
 */

/** One day of study, as the planner sees it. */
export interface StudyDay {
  date: LocalDate;
  /** Study minutes the day asked for before any catch-up: its own target or the routine's. */
  plannedMinutes: number;
  /** Study minutes done. Null for today and later, which haven't happened yet. */
  doneMinutes: number | null;
  mode: ScheduleMode;
  /** Journal energy (1–5) recorded for the day, if any. */
  energy?: number | null;
  /** The day has a study session that extra time can be added to. */
  hasStudy: boolean;
}

export interface CatchUpOptions {
  /** Minutes each missed day adds to a later day. */
  stepMinutes: number;
  /** Most missed-time minutes added to one day. */
  maxPerDay: number;
  /** Missed time older than this many days is forgiven. */
  forgiveAfterDays: number;
  /** Most vacation minutes added to one day. */
  maxVacationPerDay: number;
  /** Vacation time is spread through this date (the goal's deadline), when there is one. */
  deadline?: LocalDate | null;
}

export const DEFAULT_CATCH_UP: CatchUpOptions = {
  stepMinutes: 15,
  maxPerDay: 30,
  forgiveAfterDays: 7,
  maxVacationPerDay: 120,
  deadline: null,
};

/** Extra minutes the planner adds to one day. */
export interface DayExtra {
  /** Paying back missed study. */
  catchUpMinutes: number;
  /** Paying back vacation days. */
  vacationMinutes: number;
}

export interface CatchUpPlan {
  /** Extra time for today and later days that get some. */
  extras: Record<LocalDate, DayExtra>;
  /** Minutes still owed after the last planned day. */
  owedMinutes: number;
}

/** Without a deadline, a vacation is paid back over twice its length (at least a week). */
const VACATION_SPREAD_FACTOR = 2;
const MIN_VACATION_SPREAD_DAYS = 7;

interface Debt {
  kind: 'missed' | 'vacation';
  /** Day the time was missed (missed) or the last day of the vacation (vacation). */
  date: LocalDate;
  left: number;
  /** Vacation only: last day of the payback. */
  until: LocalDate;
}

/** A day that takes no extra time. */
export function isLightDay(day: Pick<StudyDay, 'mode' | 'energy'>): boolean {
  return (
    day.mode === 'low_energy' ||
    day.mode === 'recovery' ||
    day.mode === 'vacation' ||
    (day.energy != null && day.energy <= 2)
  );
}

const roundUp5 = (minutes: number) => Math.ceil(minutes / 5) * 5;

/**
 * Walk the days in order and work out what each day still owes and what later days add to
 * pay it back. Days before `today` are history (their `doneMinutes` counts); today and later
 * are the plan, and the extra time they're given is assumed to be done.
 */
export function planCatchUp(
  days: StudyDay[],
  today: LocalDate,
  options: Partial<CatchUpOptions> = {},
): CatchUpPlan {
  const opts = { ...DEFAULT_CATCH_UP, ...options };
  const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const debts: Debt[] = [];
  const extras: Record<LocalDate, DayExtra> = {};
  let vacationStart: LocalDate | null = null;
  let vacationMinutes = 0;

  const closeVacation = (lastDay: LocalDate) => {
    if (vacationStart && vacationMinutes > 0) {
      const length = diffDays(vacationStart, lastDay) + 1;
      const spread = Math.max(MIN_VACATION_SPREAD_DAYS, length * VACATION_SPREAD_FACTOR);
      let until = addDays(lastDay, spread);
      if (opts.deadline && opts.deadline > lastDay) until = opts.deadline;
      debts.push({ kind: 'vacation', date: lastDay, left: vacationMinutes, until });
    }
    vacationStart = null;
    vacationMinutes = 0;
  };

  for (let i = 0; i < sorted.length; i++) {
    const day = sorted[i]!;
    const past = day.date < today && day.doneMinutes !== null;

    if (day.mode === 'vacation') {
      // Every study minute of a vacation day is owed, to be spread after it ends.
      vacationStart ??= day.date;
      vacationMinutes += Math.max(0, day.plannedMinutes);
      const next = sorted[i + 1];
      if (!next || next.mode !== 'vacation') closeVacation(day.date);
      continue;
    }

    // Forgive missed time that has waited too long.
    for (let d = debts.length - 1; d >= 0; d--) {
      const debt = debts[d]!;
      if (
        debt.left <= 0 ||
        (debt.kind === 'missed' && diffDays(debt.date, day.date) > opts.forgiveAfterDays)
      ) {
        debts.splice(d, 1);
      }
    }

    // What this day takes on: a step per missed day, and its share of each vacation.
    const takes = new Map<Debt, number>();
    if (day.hasStudy && !isLightDay(day)) {
      let room = opts.maxPerDay;
      for (const debt of debts) {
        if (debt.kind !== 'missed' || room <= 0) continue;
        const take = Math.min(opts.stepMinutes, debt.left, room);
        takes.set(debt, take);
        room -= take;
      }
      let vacationRoom = opts.maxVacationPerDay;
      for (const debt of debts) {
        if (debt.kind !== 'vacation' || vacationRoom <= 0) continue;
        const daysLeft = Math.max(1, diffDays(day.date, debt.until) + 1);
        const take = Math.min(roundUp5(debt.left / daysLeft), debt.left, vacationRoom);
        takes.set(debt, take);
        vacationRoom -= take;
      }
    }
    const catchUp = sum([...takes].filter(([d]) => d.kind === 'missed').map(([, m]) => m));
    const vacation = sum([...takes].filter(([d]) => d.kind === 'vacation').map(([, m]) => m));

    if (!past) {
      if (catchUp > 0 || vacation > 0) {
        extras[day.date] = { catchUpMinutes: catchUp, vacationMinutes: vacation };
      }
      for (const [debt, take] of takes) debt.left -= take;
      continue;
    }

    // History: the day's own time comes first, anything beyond it pays back the takes, and
    // more than that pays back older debts early.
    const done = Math.max(0, day.doneMinutes ?? 0);
    let surplus = done - day.plannedMinutes;
    for (const [debt, take] of takes) {
      if (surplus <= 0) break;
      const paid = Math.min(take, surplus);
      debt.left -= paid;
      surplus -= paid;
    }
    for (const debt of debts) {
      if (surplus <= 0) break;
      const paid = Math.min(debt.left, surplus);
      debt.left -= paid;
      surplus -= paid;
    }
    const shortfall = Math.round(day.plannedMinutes - done);
    if (shortfall > 0)
      debts.push({ kind: 'missed', date: day.date, left: shortfall, until: day.date });
  }

  const lastDate = sorted.at(-1)?.date;
  if (lastDate) closeVacation(lastDate);
  return { extras, owedMinutes: Math.round(sum(debts.map((d) => Math.max(0, d.left)))) };
}

function sum(values: number[]): number {
  return values.reduce((total, v) => total + v, 0);
}

/** Minutes at the start of a session spent revising the previous day's subjects. */
export function revisionMinutesFor(sessionMinutes: number): number {
  if (sessionMinutes < 30) return 0;
  return sessionMinutes >= 120 ? 20 : 10;
}

/** A day's own study plan, chosen on the home screen. */
export interface DayStudyPlan {
  /** Study minutes for the day, replacing the routine's. */
  targetMinutes?: number | null;
  /** Finish studying by this time. */
  endBy?: LocalTime | null;
  pomodoro?: PomodoroChoice | null;
}

/** What planning did to one study session; the timer and the schedule show it. */
export interface OccurrenceStudyPlan {
  /** Minutes added (or, when negative, removed) to meet the day's own target. */
  targetDeltaMinutes: number;
  catchUpMinutes: number;
  vacationMinutes: number;
  /** Minutes at the start of the session for revising the previous day. */
  revisionMinutes: number;
  /** Subjects studied on the previous day, to revise. */
  reviseSubjects: string[];
  pomodoro: PomodoroChoice | null;
}

export interface ApplyStudyPlanInput {
  /** Per-day extras from `planCatchUp`. */
  extras: Record<LocalDate, DayExtra>;
  /** Per-day plans chosen by the user. */
  dayPlans: Record<LocalDate, DayStudyPlan>;
  /** Subjects studied on each day, for the next day's revision. */
  studiedSubjects?: Record<LocalDate, string[]>;
  /** The user's usual Pomodoro style. */
  defaultPomodoro?: PomodoroChoice | null;
  /** Days before this are history and left as they were. */
  today: LocalDate;
  ctx: TimeContext;
}

const MIN_SESSION_MINUTES = 15;
const MAX_SESSION_MINUTES = 360;

/** Study sessions whose length the planner may change. */
function adjustable(o: Occurrence): boolean {
  return (
    CATEGORY_META[o.category].learning &&
    o.status === 'pending' &&
    (o.modeAction === 'keep' || o.modeAction === 'shorten')
  );
}

/**
 * Stretch or trim each day's study sessions to its plan: the day's own target if it has one,
 * plus catch-up and vacation time. Time is added to the day's last study session first, as
 * far as the next fixed activity allows; anything that doesn't fit is left off rather than
 * overlapping it. Every study session is labelled with its Pomodoro style and revision.
 */
export function applyStudyPlan(
  occurrences: Occurrence[],
  input: ApplyStudyPlanInput,
): Occurrence[] {
  const byDate = new Map<LocalDate, Occurrence[]>();
  for (const o of occurrences) {
    const list = byDate.get(o.displayDate) ?? [];
    list.push(o);
    byDate.set(o.displayDate, list);
  }
  const changed = new Map<string, Occurrence>();

  for (const [date, list] of byDate) {
    if (date < input.today) continue;
    const plan = input.dayPlans[date];
    const extra = input.extras[date];
    const study = list.filter(adjustable).sort(compareOccurrences);
    if (study.length === 0) continue;

    const current = sum(study.map((o) => o.durationMinutes));
    const target = plan?.targetMinutes ?? null;
    const targetDelta = target === null ? 0 : target - current;
    const catchUp = extra?.catchUpMinutes ?? 0;
    const vacation = extra?.vacationMinutes ?? 0;

    const lengths = new Map(study.map((o) => [o.key, o.durationMinutes]));
    let delta = targetDelta + catchUp + vacation;
    if (delta < 0) {
      // Trim from the last session back, keeping each at a usable length.
      for (const o of [...study].reverse()) {
        if (delta >= 0) break;
        const len = lengths.get(o.key)!;
        const cut = Math.min(-delta, Math.max(0, len - MIN_SESSION_MINUTES));
        lengths.set(o.key, len - cut);
        delta += cut;
      }
    } else if (delta > 0) {
      const sorted = [...list].sort(compareOccurrences);
      for (const o of [...study].reverse()) {
        if (delta <= 0) break;
        const len = lengths.get(o.key)!;
        const room = Math.min(
          roomAfter(o, sorted, plan?.endBy, input.ctx),
          MAX_SESSION_MINUTES - len,
        );
        const add = Math.max(0, Math.min(delta, Math.floor(room / 5) * 5));
        lengths.set(o.key, len + add);
        delta -= add;
      }
    }

    const reviseSubjects = input.studiedSubjects?.[addDays(date, -1)] ?? [];
    const total = sum([...lengths.values()]);
    let catchUpLeft = catchUp;
    let vacationLeft = vacation;
    for (const [index, o] of study.entries()) {
      const len = lengths.get(o.key)!;
      const added = len - o.durationMinutes;
      // Added time pays catch-up first, then vacation; the rest is the day's own target.
      const catchUpHere = Math.min(Math.max(0, added), catchUpLeft);
      const vacationHere = Math.min(Math.max(0, added - catchUpHere), vacationLeft);
      catchUpLeft -= catchUpHere;
      vacationLeft -= vacationHere;
      changed.set(o.key, {
        ...o,
        durationMinutes: len,
        ...occurrenceInterval(o.displayDate, o.startTime, len, input.ctx),
        studyPlan: {
          targetDeltaMinutes: added - catchUpHere - vacationHere,
          catchUpMinutes: catchUpHere,
          vacationMinutes: vacationHere,
          revisionMinutes: index === 0 && reviseSubjects.length > 0 ? revisionMinutesFor(total) : 0,
          reviseSubjects: index === 0 ? reviseSubjects : [],
          pomodoro: plan?.pomodoro ?? input.defaultPomodoro ?? null,
        },
      });
    }
  }

  if (changed.size === 0) return occurrences;
  return occurrences.map((o) => changed.get(o.key) ?? o).sort(compareOccurrences);
}

/**
 * Minutes a session can grow by before it runs into the next blocking activity, the end of
 * its day or the day's "finish by" time.
 */
function roomAfter(
  session: Occurrence,
  dayAgenda: Occurrence[],
  endBy: LocalTime | null | undefined,
  ctx: TimeContext,
): number {
  const end = Date.parse(session.end);
  let limit = logicalDayEnd(session.displayDate, ctx).toMillis();
  for (const o of dayAgenda) {
    if (o.key === session.key || !o.blocking || o.durationMinutes <= 0) continue;
    if (o.status === 'skipped' || o.modeAction === 'skip') continue;
    const start = Date.parse(o.start);
    if (start >= end && start < limit) limit = start;
    // Something already overlapping the session's end leaves no room.
    if (start < end && Date.parse(o.end) > end) return 0;
  }
  if (endBy) {
    const finish = logicalDateTime(session.displayDate, endBy, ctx).toMillis();
    if (finish > Date.parse(session.start)) limit = Math.min(limit, finish);
  }
  return Math.max(0, Math.floor((limit - end) / 60_000));
}

export interface StudySlotInput {
  /** The day's agenda (blocking activities are avoided). */
  agenda: Occurrence[];
  date: LocalDate;
  minutes: number;
  ctx: TimeContext;
  /** Finish by this time. */
  endBy?: LocalTime | null;
  /** Study late in the free time (evening) or early (morning). */
  prefer?: 'morning' | 'evening';
  /** Don't start before this instant (e.g. now, when planning today). */
  notBefore?: number;
  /** Daily ranges to keep clear, such as quiet hours. */
  avoid?: DailyRange[];
}

/**
 * Where a new study session fits on a day with none: the latest free time before `endBy`
 * (or the earliest, for morning people), shortened to the biggest gap when the whole length
 * doesn't fit. Null when the day has no free 15 minutes.
 */
export function findStudySlot(
  input: StudySlotInput,
): { startTime: LocalTime; durationMinutes: number } | null {
  const { ctx, date } = input;
  const dayStart = logicalDateTime(
    date,
    fromLogicalMinutes(0, ctx.dayBoundaryMinutes),
    ctx,
  ).toMillis();
  let windowEnd = logicalDayEnd(date, ctx).toMillis();
  if (input.endBy)
    windowEnd = Math.min(windowEnd, logicalDateTime(date, input.endBy, ctx).toMillis());
  const windowStart = Math.max(dayStart, input.notBefore ?? dayStart);
  const busy: Interval[] = input.agenda
    .filter(
      (o) =>
        o.blocking && o.durationMinutes > 0 && o.status !== 'skipped' && o.modeAction !== 'skip',
    )
    .map((o) => ({ start: Date.parse(o.start), end: Date.parse(o.end) }));
  for (const range of input.avoid ?? []) busy.push(...dailyRangeIntervals(range, date, date, ctx));
  const gaps = freeGaps(busy, windowStart, windowEnd, MIN_SESSION_MINUTES);
  if (gaps.length === 0) return null;

  const fits = gaps.filter((g) => g.end - g.start >= input.minutes * 60_000);
  const step = 5 * 60_000;
  let start: number;
  let length: number;
  if (fits.length > 0) {
    length = input.minutes;
    if (input.prefer === 'morning') {
      start = Math.ceil(fits[0]!.start / step) * step;
    } else {
      const gap = fits.at(-1)!;
      start = Math.floor((gap.end - length * 60_000) / step) * step;
    }
  } else {
    const gap = gaps.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
    start = Math.ceil(gap.start / step) * step;
    length = Math.floor((gap.end - start) / step) * 5;
    if (length < MIN_SESSION_MINUTES) return null;
  }
  const local = DateTime.fromMillis(start, { zone: ctx.zone });
  return { startTime: formatTime(local.hour * 60 + local.minute), durationMinutes: length };
}

/** A few words for a schedule row: "+15 min catch-up". Null when planning added nothing. */
export function studyPlanNote(o: Pick<Occurrence, 'studyPlan'>): string | null {
  const p = o.studyPlan;
  if (!p) return null;
  const extra = p.catchUpMinutes + p.vacationMinutes;
  if (extra > 0) return `+${extra} min catch-up`;
  if (p.targetDeltaMinutes !== 0) {
    return `${p.targetDeltaMinutes > 0 ? '+' : '−'}${Math.abs(p.targetDeltaMinutes)} min for your plan`;
  }
  return null;
}

/** A sentence for a session's details on what planning changed. Null when nothing did. */
export function studyPlanDetail(o: Pick<Occurrence, 'studyPlan'>): string | null {
  const p = o.studyPlan;
  if (!p) return null;
  const parts: string[] = [];
  if (p.targetDeltaMinutes > 0) parts.push(`${p.targetDeltaMinutes} min more for your day’s plan`);
  if (p.targetDeltaMinutes < 0) parts.push(`${-p.targetDeltaMinutes} min less for your day’s plan`);
  if (p.catchUpMinutes > 0) parts.push(`${p.catchUpMinutes} min to catch up on missed study`);
  if (p.vacationMinutes > 0) parts.push(`${p.vacationMinutes} min from your vacation`);
  const sentences: string[] = [];
  if (parts.length > 0) sentences.push(`Includes ${parts.join(', ')}.`);
  if (p.revisionMinutes > 0) {
    const what = p.reviseSubjects.length > 0 ? p.reviseSubjects.join(', ') : 'the day before';
    sentences.push(`Starts with ${p.revisionMinutes} min revising ${what}.`);
  }
  return sentences.length > 0 ? sentences.join(' ') : null;
}
