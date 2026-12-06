import type { Weekday } from '../../constants';
import { addMinutesToTime, fromLogicalMinutes, minutesBetween, type LocalTime } from '../../time';
import { categoryFor, DAY_BOUNDARY, lm, pickSpread, round5, type PlanContext } from './context';
import { mergeIssues, type PlanIssue } from './issues';
import type { RoutineBuilder } from './routine-builder';
import { EXERCISE_BUFFER_MINUTES, floor5, Timeline, type Span } from './timeline';

/** Times later steps (reminders, habits) need from the placed routine. */
export interface RoutineAnchors {
  /** Morning planning starts 15 minutes after waking; milestone reminders use it too. */
  planningStart: LocalTime;
  /** End of the last weekday study session, if there is one. */
  studyEnd: LocalTime | null;
  /** Whether weekday studying happens in the evening (some or all of it). */
  eveningStudy: boolean;
  /** Days with an exercise session. */
  gymDays: Weekday[];
  /** What could not be placed exactly as asked. */
  issues: PlanIssue[];
}

/** Logical minutes (04:00 = 0) back to a wall-clock time. */
const at = (minutes: number): LocalTime => fromLogicalMinutes(minutes, DAY_BOUNDARY);

/**
 * Place the weekly routine around fixed commitments: sleep, work and an exercise session at a
 * fixed time first, then study in the time that is left (mornings first when preferred), then
 * the weekend, then exercise without a fixed time wherever it fits. Nothing is placed on top of
 * something else, except a fixed exercise time the user chose (reported as an issue).
 */
export function buildRoutine(b: RoutineBuilder, ctx: PlanContext): RoutineAnchors {
  const issues: PlanIssue[] = [];
  const { windDownStart, planningStart } = addSleep(b, ctx);
  const getReadyStart = addWork(b, ctx);
  const tl = new Timeline(b, lm(ctx.answers.sleep.targetWake), lm(windDownStart));
  const exercise = exercisePlan(ctx);
  const fixedDays = exercise?.time ? addFixedExercise(b, tl, exercise, issues) : [];
  if (!studiesBeforeWork(ctx)) addMorningRevision(b, ctx, tl, planningStart, getReadyStart);
  const study = addStudyBlocks(b, ctx, tl, planningStart, getReadyStart, issues);
  addWeekend(b, ctx, tl, planningStart, issues);
  const flexDays =
    exercise && !exercise.time
      ? addFlexibleExercise(b, ctx, tl, exercise, study.endByDay, planningStart, issues)
      : [];
  checkSleep(ctx, issues);
  return {
    planningStart,
    studyEnd: study.end,
    eveningStudy: study.evening,
    gymDays: [...fixedDays, ...flexDays].sort((x, y) => x - y),
    issues: mergeIssues(issues),
  };
}

/** Morning study before work replaces the separate light revision. */
function studiesBeforeWork({ answers }: PlanContext): boolean {
  return answers.work.enabled && answers.study.preferredWindow === 'morning';
}

/** Sleep (with an optional gradual bedtime shift), wind-down and morning planning. */
function addSleep(b: RoutineBuilder, { answers, start, days }: PlanContext) {
  const { targetBedtime: bed, targetWake: wake, currentBedtime } = answers.sleep;
  const shift = answers.sleep.gradualShift && lm(currentBedtime) > lm(bed);
  const windDownStart = addMinutesToTime(bed, -30);

  b.add({
    ref: 'sleep',
    title: 'Sleep',
    category: 'sleep',
    startTime: bed,
    durationMinutes: minutesBetween(bed, wake),
    days: days.all,
    priority: 'critical',
    essential: true,
    blocking: true,
    description: 'Protect it — everything else depends on it.',
    progression: shift
      ? { fromTime: currentBedtime, stepMinutes: 15, everyDays: 3, startDate: start, keepEnd: true }
      : null,
  });
  b.add({
    ref: 'wind_down',
    title: 'Wind down & prepare for sleep',
    category: 'sleep',
    startTime: windDownStart,
    durationMinutes: 30,
    days: days.all,
    priority: 'high',
    blocking: true,
    description: 'Evening journal, screens down, lights low.',
    progression: shift
      ? {
          fromTime: addMinutesToTime(currentBedtime, -30),
          stepMinutes: 15,
          everyDays: 3,
          startDate: start,
          keepEnd: false,
        }
      : null,
  });

  const planningStart = addMinutesToTime(wake, 15);
  b.add({
    ref: 'morning_planning',
    title: 'Morning planning & journal',
    category: 'journaling',
    startTime: planningStart,
    durationMinutes: 15,
    days: days.all,
    priority: 'medium',
    description: 'Top three tasks, energy check, today’s plan.',
    modeBehavior: { recovery: 'keep' },
  });
  return { windDownStart, planningStart };
}

/** Getting ready and commuting, work itself, and a protected hour after work. */
function addWork(b: RoutineBuilder, { answers, days }: PlanContext): LocalTime | null {
  const work = answers.work;
  if (!work.enabled || days.work.length === 0) return null;
  const prep = work.commuteMinutes + 15;
  const getReadyStart = addMinutesToTime(work.start, -prep);
  b.add({
    ref: 'get_ready',
    title: work.commuteMinutes > 0 ? 'Get ready & commute' : 'Get ready',
    category: 'personal',
    startTime: getReadyStart,
    durationMinutes: prep,
    days: days.work,
    blocking: true,
  });
  b.add({
    ref: 'work',
    title: work.label,
    category: 'job',
    startTime: work.start,
    durationMinutes: minutesBetween(work.start, work.end),
    days: days.work,
    priority: 'critical',
    essential: true,
    blocking: true,
  });
  b.add({
    ref: 'after_work',
    title: work.commuteMinutes > 0 ? 'Commute, rest & food' : 'Rest & food',
    category: 'rest',
    startTime: work.end,
    durationMinutes: 60,
    days: days.work,
    blocking: true,
    description: 'Decompress before studying. This hour is protected.',
  });
  return getReadyStart;
}

/** Light revision after morning planning, shortened to fit before getting ready for work. */
function addMorningRevision(
  b: RoutineBuilder,
  { answers, primary, days }: PlanContext,
  tl: Timeline,
  planningStart: LocalTime,
  getReadyStart: LocalTime | null,
) {
  const morning = answers.study.morningRevisionMinutes;
  if (!primary || morning < 10 || days.weekdayStudy.length === 0) return;
  const revStart = addMinutesToTime(planningStart, 30);
  const room = getReadyStart ? lm(getReadyStart) - lm(revStart) : morning;
  const duration = Math.min(morning, room);
  if (duration < 10) return;
  b.add({
    ref: 'morning_revision',
    title: 'Light revision',
    category: categoryFor(primary.kind),
    trackRef: primary.ref,
    startTime: revStart,
    durationMinutes: duration,
    days: days.weekdayStudy.filter((d) => tl.fits(d, lm(revStart), duration)),
    priority: 'low',
    description: 'Revisit problems due for spaced revision. Light, not new material.',
    modeBehavior: { busy: 'optional', low_energy: 'optional', recovery: 'skip' },
  });
}

/** A break between study sessions, named for the time of day it falls in. */
function breakTitle(start: number): string {
  if (start >= lm('17:00') && start < lm('21:30')) return 'Break & dinner';
  if (start >= lm('12:00') && start < lm('14:30')) return 'Lunch break';
  return 'Short break';
}

/** Group days that share a layout, biggest group first (ties: the earliest day first). */
function groupDays(days: readonly Weekday[], keyOf: (day: Weekday) => string): Weekday[][] {
  const groups = new Map<string, Weekday[]>();
  for (const day of days) {
    const key = keyOf(day);
    groups.set(key, [...(groups.get(key) ?? []), day]);
  }
  return [...groups.values()].sort((x, y) => y.length - x.length || x[0]! - y[0]!);
}

interface StudyLayout {
  main: Span | null;
  dinner: Span | null;
  second: Span | null;
  /** Free (non-blocking) time from the end of evening study until wind-down. */
  personal: Span | null;
}

/** One session of `minutes` in the first free stretch from `from`, shrunk if nothing fits. */
function singleSession(tl: Timeline, day: Weekday, minutes: number, from: number): Span | null {
  const start = tl.place(day, minutes, from, from, tl.dayEnd);
  if (start !== null) return { start, end: start + minutes };
  const gap = tl.largestGap(day, from, tl.dayEnd);
  const room = gap ? floor5(gap.end - gap.start) : 0;
  return gap && room >= 15 ? { start: gap.start, end: gap.start + room } : null;
}

/**
 * One study block in the first free stretch from `from`: a main session, and for 90 minutes or
 * more a dinner break and a second session. Shrinks to the longest free stretch when the whole
 * block doesn't fit before wind-down.
 */
function blockLayout(tl: Timeline, day: Weekday, total: number, from: number) {
  const split = total >= 90;
  const need = split ? total + 30 : total;
  let start = tl.place(day, need, from, from, tl.dayEnd);
  let a = split ? round5((total * 7) / 12) : total;
  let b = total - a;
  if (start === null) {
    const gap = tl.largestGap(day, from, tl.dayEnd);
    const room = gap ? floor5(gap.end - gap.start) : 0;
    if (!gap || room < 15) return null;
    start = gap.start;
    if (split && room >= 120) {
      a = round5(((room - 30) * 7) / 12);
      b = floor5(room - 30 - a);
    } else {
      a = Math.min(total, room);
      b = 0;
    }
  }
  const main = { start, end: start + a };
  if (b <= 0) return { main, dinner: null, second: null };
  const dinner = { start: main.end, end: main.end + 30 };
  return { main, dinner, second: { start: dinner.end, end: dinner.end + b } };
}

/**
 * The weekday study time: a main session for the primary track and (after a dinner break) a
 * second session that rotates through the other tracks. With work and a morning preference the
 * main session goes before work and the rest after it. Days whose free time differs (a fixed
 * exercise session, say) get their own copy of the sessions. Whatever is left before wind-down
 * becomes flexible personal time.
 */
function addStudyBlocks(
  b: RoutineBuilder,
  ctx: PlanContext,
  tl: Timeline,
  planningStart: LocalTime,
  getReadyStart: LocalTime | null,
  issues: PlanIssue[],
): { end: LocalTime | null; evening: boolean; endByDay: Map<Weekday, number> } {
  const { answers, primary, secondary, days } = ctx;
  const total = answers.study.weekdayMinutes;
  const endByDay = new Map<Weekday, number>();
  if (!primary || total < 15 || days.weekdayStudy.length === 0) {
    return { end: null, evening: false, endByDay };
  }
  const work = answers.work;
  const from = work.enabled
    ? lm(work.end) + 60
    : answers.study.preferredWindow === 'morning'
      ? lm(addMinutesToTime(answers.sleep.targetWake, 75))
      : lm('18:00');

  const layouts = new Map<Weekday, StudyLayout>();
  for (const day of days.weekdayStudy) {
    let layout: Omit<StudyLayout, 'personal'> | null = null;
    if (studiesBeforeWork(ctx)) {
      const morningEnd = getReadyStart ? lm(getReadyStart) : tl.dayEnd;
      const gap = tl.largestGap(day, lm(planningStart) + 30, morningEnd);
      const room = gap ? floor5(gap.end - gap.start) : 0;
      if (gap && room >= 30) {
        const main = { start: gap.start, end: gap.start + Math.min(total, room) };
        const rest = total - (main.end - main.start);
        let second: Span | null = null;
        if (rest >= 15) second = singleSession(tl, day, rest, from);
        layout = { main, dinner: null, second };
      } else {
        issues.push({ kind: 'morning_too_short', days: [day], availableMinutes: room });
      }
    }
    layout ??= blockLayout(tl, day, total, from) ?? { main: null, dinner: null, second: null };

    const segments = [layout.main, layout.dinner, layout.second].filter((s): s is Span => !!s);
    const studied = [layout.main, layout.second].reduce((n, s) => n + (s ? s.end - s.start : 0), 0);
    if (studied < total - 5) {
      issues.push({
        kind: 'study_shortfall',
        scope: 'weekday',
        days: [day],
        requestedMinutes: total,
        placedMinutes: studied,
      });
    }
    const eveningEnd = segments.filter((s) => s.start >= from).at(-1)?.end;
    if (segments.length > 0) endByDay.set(day, Math.max(...segments.map((s) => s.end)));
    const personalFrom = eveningEnd ?? from;
    layouts.set(day, {
      ...layout,
      personal: tl.dayEnd - personalFrom >= 30 ? { start: personalFrom, end: tl.dayEnd } : null,
    });
  }

  const rotation = secondary.length > 0 ? secondary : [primary];
  const trackOf = new Map(days.weekdayStudy.map((d, i) => [d, rotation[i % rotation.length]!]));
  const groups = groupDays(days.weekdayStudy, (d) => JSON.stringify(layouts.get(d)));
  groups.forEach((group, i) => {
    const suffix = i === 0 ? '' : `_${i + 1}`;
    const layout = layouts.get(group[0]!)!;
    if (layout.main) {
      b.add({
        ref: `session_main${suffix}`,
        title: `${primary.title} deep work`,
        category: categoryFor(primary.kind),
        trackRef: primary.ref,
        startTime: at(layout.main.start),
        durationMinutes: layout.main.end - layout.main.start,
        days: group,
        priority: 'high',
        description: 'Main learning session. Phone away, one problem or concept at a time.',
      });
    }
    if (layout.dinner) {
      b.add({
        ref: `dinner_break${suffix}`,
        title: breakTitle(layout.dinner.start),
        category: 'food',
        startTime: at(layout.dinner.start),
        durationMinutes: 30,
        days: group,
      });
    }
    if (layout.second) {
      for (const t of rotation) {
        b.add({
          ref: `session_${t.ref}${suffix}`,
          title: t.ref === primary.ref ? `${t.title} practice` : `${t.title} session`,
          category: categoryFor(t.kind),
          trackRef: t.ref,
          startTime: at(layout.second.start),
          durationMinutes: layout.second.end - layout.second.start,
          days: group.filter((d) => trackOf.get(d) === t),
          priority: 'high',
        });
      }
    }
    if (layout.personal) {
      b.add({
        ref: `personal_time${suffix}`,
        title: 'Personal time',
        category: 'personal',
        startTime: at(layout.personal.start),
        durationMinutes: layout.personal.end - layout.personal.start,
        days: group,
        priority: 'low',
        blocking: false,
        description: 'Free time. Missed sessions can be moved here if you choose to.',
      });
    }
  });

  const ends = [...endByDay.values()];
  return {
    end: ends.length > 0 ? at(Math.max(...ends)) : null,
    evening: [...layouts.values()].some((l) =>
      [l.main, l.second].some((s) => s && s.start >= from),
    ),
    endByDay,
  };
}

/**
 * A longer session on free days (two with a lunch break in between above three hours), and the
 * weekly review on the first rest day.
 */
function addWeekend(
  b: RoutineBuilder,
  { answers, primary, days }: PlanContext,
  tl: Timeline,
  planningStart: LocalTime,
  issues: PlanIssue[],
) {
  const wake = answers.sleep.targetWake;
  const requested = answers.study.weekendMinutes;
  const minutes = Math.min(requested, 480);
  const preferred =
    lm('11:00') >= lm(addMinutesToTime(wake, 60)) ? lm('11:00') : lm(addMinutesToTime(wake, 120));
  const from = lm(planningStart) + 30;

  if (primary && minutes >= 30 && days.weekendStudy.length > 0) {
    const split = minutes > 180;
    const layouts = new Map<Weekday, { first: Span; lunch: Span | null; second: Span | null }>();
    for (const day of days.weekendStudy) {
      const need = split ? minutes + 60 : minutes;
      let start = tl.place(day, need, preferred, from, tl.dayEnd);
      let total = minutes;
      if (start === null) {
        const gap = tl.largestGap(day, from, tl.dayEnd);
        total = gap ? floor5(gap.end - gap.start - (split ? 60 : 0)) : 0;
        if (!gap || total < 30) {
          issues.push({
            kind: 'study_shortfall',
            scope: 'weekend',
            days: [day],
            requestedMinutes: requested,
            placedMinutes: 0,
          });
          continue;
        }
        start = gap.start;
      }
      const firstMinutes = split ? round5(total / 2) : total;
      const first = { start, end: start + firstMinutes };
      const lunch = split ? { start: first.end, end: first.end + 60 } : null;
      const second = lunch ? { start: lunch.end, end: lunch.end + (total - firstMinutes) } : null;
      layouts.set(day, { first, lunch, second });
      if (total < requested - 5) {
        issues.push({
          kind: 'study_shortfall',
          scope: 'weekend',
          days: [day],
          requestedMinutes: requested,
          placedMinutes: total,
        });
      }
    }
    const placed = days.weekendStudy.filter((d) => layouts.has(d));
    groupDays(placed, (d) => JSON.stringify(layouts.get(d))).forEach((group, i) => {
      const suffix = i === 0 ? '' : `_${i + 1}`;
      const { first, lunch, second } = layouts.get(group[0]!)!;
      const session = {
        category: categoryFor(primary.kind),
        trackRef: primary.ref,
        days: group,
        priority: 'high' as const,
        description: 'Contest, mock interview, or a long practice block.',
      };
      b.add({
        ...session,
        ref: `weekend_deep${suffix}`,
        title: 'Weekend deep session',
        startTime: at(first.start),
        durationMinutes: first.end - first.start,
      });
      if (lunch && second) {
        b.add({
          ref: `weekend_lunch${suffix}`,
          title: 'Lunch break',
          category: 'food',
          startTime: at(lunch.start),
          durationMinutes: 60,
          days: group,
        });
        b.add({
          ...session,
          ref: `weekend_second${suffix}`,
          title: 'Weekend practice',
          startTime: at(second.start),
          durationMinutes: second.end - second.start,
        });
      }
    });
  }

  const reviewDay: Weekday = answers.restDays[0] ?? 7;
  const reviewStart = tl.fits(reviewDay, preferred, 45)
    ? preferred
    : tl.fits(reviewDay, lm('17:00'), 45)
      ? lm('17:00')
      : (tl.place(reviewDay, 45, preferred, from, tl.dayEnd) ?? lm('17:00'));
  b.add({
    ref: 'weekly_review',
    title: 'Weekly review & planning',
    category: 'journaling',
    startTime: at(reviewStart),
    durationMinutes: 45,
    days: [reviewDay],
    priority: 'high',
    description: 'Look at the week’s numbers, reflect, and plan the next week.',
    modeBehavior: { recovery: 'keep' },
  });
}

interface ExercisePlan {
  activity: string;
  minutes: number;
  time: LocalTime | null;
  sessions: number;
  /** Days the user chose; empty lets the generator pick. */
  chosenDays: Weekday[];
  /** Days it may pick from: every day except rest days. */
  candidates: Weekday[];
}

function exercisePlan({ answers, days }: PlanContext): ExercisePlan | null {
  const f = answers.fitness;
  if (!f.enabled || f.sessionsPerWeek <= 0) return null;
  return {
    activity: f.activity?.trim() || 'Gym',
    minutes: f.durationMinutes,
    time: f.time ?? null,
    sessions: f.sessionsPerWeek,
    chosenDays: [...f.days],
    candidates: days.all.filter((d) => !days.rest.has(d)),
  };
}

function exerciseFields(e: ExercisePlan) {
  const gym = /^(gym|workout|weights|strength( training)?)$/i.test(e.activity);
  return {
    title: e.activity,
    category: 'gym' as const,
    durationMinutes: e.minutes,
    priority: 'medium' as const,
    description: gym
      ? 'Strength and mobility. Recovery days are part of the plan.'
      : 'Your exercise slot. Recovery days are part of the plan.',
  };
}

/**
 * Exercise at the time the user chose, on the chosen days (or spread over the week). It is kept
 * even when it overlaps something (reported), but never placed outside the waking day.
 */
function addFixedExercise(
  b: RoutineBuilder,
  tl: Timeline,
  e: ExercisePlan,
  issues: PlanIssue[],
): Weekday[] {
  const time = e.time!;
  const start = lm(time);
  const days = e.chosenDays.length > 0 ? e.chosenDays : pickSpread(e.candidates, e.sessions);
  const planning = b.activities.find((a) => a.ref === 'morning_planning');
  const planningLater: Weekday[] = [];
  const placed: Weekday[] = [];
  for (const day of days) {
    if (start < tl.dayStart || start + e.minutes > tl.dayEnd) {
      issues.push({ kind: 'exercise_outside_day', days: [day], activity: e.activity, time });
      continue;
    }
    // Morning planning is ours to move: on these days it follows the workout instead.
    const clash = [...new Set(tl.clashes(day, start, e.minutes))].filter((title) => {
      if (title !== planning?.title) return true;
      planningLater.push(day);
      return false;
    });
    if (clash.length > 0) {
      issues.push({ kind: 'exercise_clash', days: [day], activity: e.activity, time, with: clash });
    }
    placed.push(day);
  }
  b.add({ ...exerciseFields(e), ref: 'gym_weekday', startTime: time, days: placed });

  if (planning && planningLater.length > 0) {
    b.removeDays('morning_planning', planningLater);
    const after = start + e.minutes + EXERCISE_BUFFER_MINUTES;
    b.add({
      ref: 'morning_planning_2',
      title: planning.title,
      category: planning.category,
      startTime: at(after),
      durationMinutes: planning.durationMinutes,
      days: planningLater.filter((d) => tl.fits(d, after, planning.durationMinutes)),
      priority: planning.priority,
      description: planning.description,
      modeBehavior: planning.modeBehavior,
    });
  }
  return placed;
}

/**
 * Exercise without a fixed time: 15 minutes after studying ends, else at 18:00, else in any
 * free stretch (evenings first). Chosen days without room are reported; otherwise the sessions
 * are spread over the days that have room.
 */
function addFlexibleExercise(
  b: RoutineBuilder,
  { days }: PlanContext,
  tl: Timeline,
  e: ExercisePlan,
  studyEndByDay: Map<Weekday, number>,
  planningStart: LocalTime,
  issues: PlanIssue[],
): Weekday[] {
  const slotOn = (day: Weekday): number | null => {
    const end = studyEndByDay.get(day);
    const candidates = [...(end === undefined ? [] : [end + 15]), lm('18:00')];
    const direct = candidates.find((c) => tl.fits(day, c, e.minutes));
    if (direct !== undefined) return direct;
    const buffer = EXERCISE_BUFFER_MINUTES;
    const slot = tl.place(
      day,
      e.minutes + 2 * buffer,
      lm('17:00'),
      lm(planningStart) + 15,
      tl.dayEnd,
    );
    return slot === null ? null : slot + buffer;
  };

  const startOf = new Map<Weekday, number>();
  if (e.chosenDays.length > 0) {
    for (const day of e.chosenDays) {
      const start = slotOn(day);
      if (start === null) {
        issues.push({
          kind: 'exercise_no_room',
          days: [day],
          activity: e.activity,
          minutes: e.minutes,
        });
      } else startOf.set(day, start);
    }
  } else {
    const open = new Map<Weekday, number>();
    for (const day of e.candidates) {
      const start = slotOn(day);
      if (start !== null) open.set(day, start);
    }
    const picked = pickSpread([...open.keys()], e.sessions);
    for (const day of picked) startOf.set(day, open.get(day)!);
    if (picked.length < e.sessions) {
      issues.push({
        kind: 'exercise_short',
        days: picked,
        activity: e.activity,
        requested: e.sessions,
        placed: picked.length,
        minutes: e.minutes,
      });
    }
  }

  const placed = [...startOf.keys()].sort((x, y) => x - y);
  const used = new Set<string>();
  for (const group of groupDays(placed, (d) => String(startOf.get(d)))) {
    const onStudyDays = group.some((d) => days.weekdayStudy.includes(d) || days.work.includes(d));
    let ref = onStudyDays ? 'gym_weekday' : 'gym_weekend';
    if (used.has(ref)) ref = `gym_${used.size + 1}`;
    used.add(ref);
    b.add({ ...exerciseFields(e), ref, startTime: at(startOf.get(group[0]!)!), days: group });
  }
  return placed;
}

/** Less than six hours of target sleep is worth a question. */
function checkSleep({ answers }: PlanContext, issues: PlanIssue[]) {
  const minutes = minutesBetween(answers.sleep.targetBedtime, answers.sleep.targetWake);
  if (minutes < 6 * 60) issues.push({ kind: 'short_sleep', minutes });
}
