import type { SkillLevel, Weekday } from '../constants';
import type { OnboardingAnswers, OnboardingAnswersInput } from '../schemas/onboarding';
import { getTemplate } from '../templates/catalog';
import { defaultAnswers } from '../templates/generate/defaults';
import { formatDayList } from '../templates/generate/issues';
import {
  addMinutesToTime,
  formatDuration,
  formatTimeLabel,
  minutesBetween,
  type LocalDate,
} from '../time';
import {
  parseSetupValue,
  SETUP_FIELDS,
  SETUP_TOPICS,
  type SetupFacts,
  type SetupField,
  type SetupTopic,
} from './fields';

export interface SetupUpdate {
  field: string;
  value: string;
}

export interface AppliedSetupUpdates {
  facts: SetupFacts;
  /** Fields that changed. */
  applied: SetupField[];
  /** Updates that were not valid (unknown field or unparseable value). */
  rejected: { field: string; value: string; reason: string }[];
}

/**
 * Apply the model's updates to the known facts. Values are parsed and validated one by one;
 * invalid ones are dropped (and stay "missing", so the chat asks again). "startOver" clears
 * everything but the time zone; a new template clears the subject choices made for the old one.
 */
export function applySetupUpdates(
  facts: SetupFacts,
  updates: readonly SetupUpdate[],
  ctx: { today: LocalDate },
): AppliedSetupUpdates {
  let next: Record<string, unknown> = { ...facts };
  const applied = new Set<SetupField>();
  const rejected: AppliedSetupUpdates['rejected'] = [];

  const known = (u: SetupUpdate): u is SetupUpdate & { field: SetupField } =>
    Object.hasOwn(SETUP_FIELDS, u.field);
  for (const u of updates) {
    if (!known(u)) rejected.push({ ...u, reason: 'unknown field' });
  }
  const valid = updates.filter(known);

  if (valid.some((u) => u.field === 'startOver' && /^(yes|true|y)$/i.test(u.value.trim()))) {
    next = facts.timezone ? { timezone: facts.timezone } : {};
    applied.add('startOver');
  }
  // The template first: it decides which subject refs are valid.
  const ordered = [
    ...valid.filter((u) => u.field === 'templateKey'),
    ...valid.filter((u) => u.field !== 'templateKey' && u.field !== 'startOver'),
  ];
  for (const u of ordered) {
    const parsed = parseSetupValue(u.field, u.value, {
      today: ctx.today,
      templateKey: next.templateKey as SetupFacts['templateKey'],
    });
    if (!parsed.ok) {
      rejected.push({ field: u.field, value: u.value, reason: parsed.reason });
      continue;
    }
    if (u.field === 'templateKey' && 'value' in parsed && parsed.value !== next.templateKey) {
      delete next.dropTracks;
      delete next.tracksConfirmed;
    }
    const key = u.field === 'deadlineMonths' ? 'deadline' : u.field;
    if ('clear' in parsed) delete next[key];
    else next[key] = parsed.value;
    applied.add(key as SetupField);
  }
  fixTwelveHourSlips(next as SetupFacts, applied);
  return { facts: next as SetupFacts, applied: [...applied], rejected };
}

/**
 * "10 to 6" recorded as 10:00–06:00, or "I sleep at 11" as 11:00: when a time just given makes
 * the day impossible and the same time twelve hours later makes it ordinary, that is what the
 * user meant. Fixed here instead of asking again.
 */
function fixTwelveHourSlips(f: SetupFacts, applied: ReadonlySet<SetupField>) {
  if (f.workStart && f.workEnd && (applied.has('workStart') || applied.has('workEnd'))) {
    const span = minutesBetween(f.workStart, f.workEnd);
    if (span === 0 || span > 16 * 60) {
      const later = addMinutesToTime(f.workEnd, 12 * 60);
      const fixed = minutesBetween(f.workStart, later);
      if (fixed >= 60 && fixed <= 14 * 60) f.workEnd = later;
    }
  }
  const sleepOk = (bed: string, wake: string) => {
    const span = minutesBetween(bed, wake);
    return span >= 4 * 60 && span <= 12 * 60;
  };
  if (
    f.currentBedtime &&
    f.currentWake &&
    minutesBetween(f.currentBedtime, f.currentWake) > 14 * 60
  ) {
    const bed = addMinutesToTime(f.currentBedtime, 12 * 60);
    const wake = addMinutesToTime(f.currentWake, -12 * 60);
    if (applied.has('currentBedtime') && sleepOk(bed, f.currentWake)) f.currentBedtime = bed;
    else if (applied.has('currentWake') && sleepOk(f.currentBedtime, wake)) f.currentWake = wake;
  }
}

export interface MissingTopic {
  topic: SetupTopic;
  fields: SetupField[];
}

/** Required facts that are still unknown, grouped by topic, in asking order. */
export function missingSetupTopics(f: SetupFacts): MissingTopic[] {
  const required: Record<SetupTopic, SetupField[]> = {
    goal:
      f.templateKey === 'new_skill'
        ? ['templateKey', 'skillName']
        : f.templateKey === 'career_transition'
          ? ['templateKey', 'targetRole']
          : ['templateKey'],
    timeline: ['deadline'],
    work:
      f.hasFixedWork === true
        ? ['hasFixedWork', 'workDays', 'workStart', 'workEnd', 'commuteMinutes']
        : ['hasFixedWork'],
    sleep: ['currentBedtime', 'currentWake'],
    study: ['weekdayStudyMinutes', 'weekendStudyMinutes'],
    tracks: ['tracksConfirmed'],
    rest: ['restDays'],
    exercise:
      f.exercise === true
        ? f.exerciseDays?.length
          ? ['exerciseActivity']
          : ['exerciseActivity', 'exerciseSessions']
        : ['exercise'],
  };
  const out: MissingTopic[] = [];
  for (const topic of SETUP_TOPICS) {
    const fields = required[topic].filter((k) => (f as Record<string, unknown>)[k] === undefined);
    if (fields.length > 0) out.push({ topic, fields });
  }
  return out;
}

/**
 * Contradictions the generator can't resolve on its own. The chat asks about these before the
 * plan is built (plan issues found by the generator are reported separately).
 */
export function setupConflicts(f: SetupFacts): string[] {
  const out: string[] = [];
  if (f.hasFixedWork && f.workStart && f.workStart === f.workEnd) {
    out.push('Work starts and ends at the same time.');
  }
  if (
    f.hasFixedWork &&
    f.workStart &&
    f.workEnd &&
    minutesBetween(f.workStart, f.workEnd) > 16 * 60
  ) {
    out.push('The working hours are longer than 16 hours; check start and end.');
  }
  if (f.currentBedtime && f.currentWake && minutesBetween(f.currentBedtime, f.currentWake) < 180) {
    out.push('Less than three hours between bedtime and waking up; check both times.');
  }
  if (
    f.currentBedtime &&
    f.currentWake &&
    minutesBetween(f.currentBedtime, f.currentWake) > 14 * 60
  ) {
    out.push('More than 14 hours between bedtime and waking up; check am and pm.');
  }
  return out;
}

/** "Low-level design" → "low_level_design", for refs of the person's own subjects. */
export const titleSlug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

/** "football" → "Football"; keeps the user's wording otherwise. */
function activityLabel(raw: string | undefined): string {
  const s = (raw ?? '').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : 'Gym';
}

/**
 * Onboarding answers from the collected facts: template defaults, overridden by everything the
 * user said. Unknown facts keep their defaults, so this also works for a partial preview.
 */
export function answersFromSetupFacts(
  f: SetupFacts,
  ctx: { timezone: string; today: LocalDate },
  /** Topics for subjects the person added (by title, e.g. from suggestions). */
  subjectTopics: Readonly<Record<string, readonly string[]>> = {},
): OnboardingAnswersInput {
  const key = f.templateKey ?? 'sde_interview';
  const template = getTemplate(key);
  const base = defaultAnswers(key, { timezone: f.timezone ?? ctx.timezone, today: ctx.today });

  const currentBedtime = f.currentBedtime ?? base.sleep.currentBedtime;
  const currentWake = f.currentWake ?? base.sleep.currentWake;
  const targetBedtime =
    f.targetBedtime ?? (f.currentBedtime ? currentBedtime : base.sleep.targetBedtime);
  const targetWake = f.targetWake ?? (f.currentWake ? currentWake : base.sleep.targetWake);

  const drop = new Set(f.dropTracks ?? []);
  const usedRefs = new Set(template.tracks.map((t) => t.ref));
  const topicsFor = (title: string) =>
    Object.entries(subjectTopics).find(([t]) => t.toLowerCase() === title.toLowerCase())?.[1];
  const added = (f.addTracks ?? []).map((title, i) => {
    let ref = `custom_${titleSlug(title) || i + 1}`;
    while (usedRefs.has(ref)) ref = `${ref}_${i + 1}`;
    usedRefs.add(ref);
    const topics = topicsFor(title)?.slice(0, 30);
    return { ref, title, kind: 'custom' as const, enabled: true, ...(topics ? { topics } : {}) };
  });
  // "Learn a new skill" names its one subject after the skill.
  const skill = key === 'new_skill' ? f.skillName : undefined;
  const tracks = [
    ...base.tracks.map((t) => ({
      ...t,
      title: skill && t.ref === 'skill' ? skill : t.title,
      enabled: !drop.has(t.ref),
    })),
    ...added,
  ];
  const level: SkillLevel = f.skillLevel ?? 'beginner';

  const exerciseDays = f.exerciseDays ?? [];
  const work = base.work;

  return {
    ...base,
    goal: {
      ...base.goal,
      title: f.goalTitle ?? (skill ? `Learn ${skill}` : base.goal.title),
      targetRole: f.targetRole ?? base.goal.targetRole,
      targetCompanies: f.targetCompanies ?? [],
      stretchCompanies: f.stretchCompanies ?? [],
    },
    deadline: f.deadline && f.deadline > base.startDate ? f.deadline : base.deadline,
    work:
      f.hasFixedWork === false
        ? { ...work, enabled: false }
        : {
            ...work,
            enabled: true,
            label: f.workLabel ?? work.label,
            days: f.workDays ?? work.days,
            start: f.workStart ?? work.start,
            end: f.workEnd ?? work.end,
            commuteMinutes: f.commuteMinutes ?? work.commuteMinutes,
          },
    sleep: { currentBedtime, currentWake, targetBedtime, targetWake, gradualShift: true },
    study: {
      weekdayMinutes: f.weekdayStudyMinutes ?? base.study.weekdayMinutes,
      weekendMinutes: f.weekendStudyMinutes ?? base.study.weekendMinutes,
      preferredWindow: f.studyWindow ?? 'evening',
      // Only when asked for: it comes on top of the study time the user named.
      morningRevisionMinutes: f.morningRevisionMinutes ?? 0,
    },
    skills: {
      levels: Object.fromEntries(tracks.map((t) => [t.ref, level])),
      notes: f.skillNotes ?? null,
    },
    tracks,
    reminders: {
      ...base.reminders,
      quietHours: {
        enabled: true,
        start: f.quietStart ?? addMinutesToTime(targetBedtime, 15),
        end: f.quietEnd ?? addMinutesToTime(targetWake, -15),
      },
    },
    restDays: f.restDays ?? base.restDays,
    fitness:
      f.exercise === false
        ? { ...base.fitness, enabled: false }
        : {
            enabled: true,
            activity: activityLabel(f.exerciseActivity),
            sessionsPerWeek: exerciseDays.length || f.exerciseSessions || 3,
            days: exerciseDays,
            durationMinutes: f.exerciseMinutes ?? 60,
            time: f.exerciseTime ?? null,
          },
  };
}

/** The facts behind saved answers, so a re-run of setup starts from what is known. */
export function setupFactsFromAnswers(a: OnboardingAnswers): SetupFacts {
  const template = getTemplate(a.templateKey);
  const templateRefs = new Set(template.tracks.map((t) => t.ref));
  const levels = Object.values(a.skills.levels);
  const level = (['advanced', 'intermediate', 'beginner'] as const).find(
    (l) => levels.filter((x) => x === l).length * 2 > levels.length,
  );
  const skillTrack = a.tracks.find((t) => t.ref === 'skill');
  const sleepChanges =
    a.sleep.targetBedtime !== a.sleep.currentBedtime || a.sleep.targetWake !== a.sleep.currentWake;
  const facts: SetupFacts = {
    templateKey: a.templateKey,
    goalTitle: a.goal.title,
    ...(a.templateKey === 'new_skill' && skillTrack && skillTrack.title !== 'New skill'
      ? { skillName: skillTrack.title.slice(0, 60) }
      : {}),
    ...(a.goal.targetRole ? { targetRole: a.goal.targetRole } : {}),
    ...(a.goal.targetCompanies.length
      ? { targetCompanies: a.goal.targetCompanies.slice(0, 20) }
      : {}),
    ...(a.goal.stretchCompanies.length
      ? { stretchCompanies: a.goal.stretchCompanies.slice(0, 20) }
      : {}),
    deadline: a.deadline,
    hasFixedWork: a.work.enabled,
    ...(a.work.enabled
      ? {
          workLabel: a.work.label,
          workDays: a.work.days,
          workStart: a.work.start,
          workEnd: a.work.end,
          commuteMinutes: a.work.commuteMinutes,
        }
      : {}),
    currentBedtime: a.sleep.currentBedtime,
    currentWake: a.sleep.currentWake,
    ...(sleepChanges
      ? { targetBedtime: a.sleep.targetBedtime, targetWake: a.sleep.targetWake }
      : {}),
    weekdayStudyMinutes: a.study.weekdayMinutes,
    weekendStudyMinutes: a.study.weekendMinutes,
    studyWindow: a.study.preferredWindow,
    ...(a.study.morningRevisionMinutes
      ? { morningRevisionMinutes: a.study.morningRevisionMinutes }
      : {}),
    ...(level ? { skillLevel: level } : {}),
    ...(a.skills.notes ? { skillNotes: a.skills.notes.slice(0, 500) } : {}),
    tracksConfirmed: true,
    dropTracks: a.tracks.filter((t) => templateRefs.has(t.ref) && !t.enabled).map((t) => t.ref),
    addTracks: a.tracks
      .filter((t) => !templateRefs.has(t.ref) && t.enabled)
      .map((t) => t.title.slice(0, 60))
      .slice(0, 6),
    restDays: a.restDays,
    exercise: a.fitness.enabled && a.fitness.sessionsPerWeek > 0,
    ...(a.fitness.enabled
      ? {
          exerciseActivity: a.fitness.activity,
          exerciseSessions: Math.max(1, a.fitness.sessionsPerWeek),
          ...(a.fitness.days.length ? { exerciseDays: a.fitness.days } : {}),
          ...(a.fitness.time ? { exerciseTime: a.fitness.time } : {}),
          exerciseMinutes: a.fitness.durationMinutes,
        }
      : {}),
    quietStart: a.reminders.quietHours.start,
    quietEnd: a.reminders.quietHours.end,
    timezone: a.timezone,
  };
  return facts;
}

/** Topics of the person's own subjects in saved answers, by title (see answersFromSetupFacts). */
export function subjectTopicsFromAnswers(a: OnboardingAnswers): Record<string, string[]> {
  const templateRefs = new Set(getTemplate(a.templateKey).tracks.map((t) => t.ref));
  return Object.fromEntries(
    a.tracks
      .filter((t) => !templateRefs.has(t.ref) && t.topics?.length)
      .map((t) => [t.title, t.topics!]),
  );
}

export interface SetupSummaryLine {
  topic: SetupTopic;
  label: string;
  /** Null while the chat hasn't learned it yet. */
  value: string | null;
}

const TOPIC_LABEL: Record<SetupTopic, string> = {
  goal: 'Goal',
  timeline: 'Ready by',
  work: 'Work',
  sleep: 'Sleep',
  study: 'Study time',
  tracks: 'Subjects',
  rest: 'Rest days',
  exercise: 'Exercise',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "15 Dec 2027". */
export const dateLabel = (d: LocalDate) =>
  `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const time = (t: string) => formatTimeLabel(t);
const days = (d: readonly Weekday[]) => formatDayList(d);

/** One readable line per topic: what the chat understood so far ("What I know" panel). */
export function summarizeSetupFacts(f: SetupFacts): SetupSummaryLine[] {
  const missing = new Set(missingSetupTopics(f).map((m) => m.topic));
  const template = f.templateKey ? getTemplate(f.templateKey) : null;
  const value: Record<SetupTopic, string | null> = {
    goal: template
      ? [
          f.goalTitle ?? (f.skillName ? `Learn ${f.skillName}` : template.title),
          f.targetCompanies?.length ? f.targetCompanies.join(', ') : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : null,
    timeline: f.deadline ? dateLabel(f.deadline) : null,
    work:
      f.hasFixedWork === false
        ? 'No fixed hours'
        : f.hasFixedWork
          ? [
              f.workLabel && f.workLabel !== 'Work' ? f.workLabel : null,
              f.workDays ? days(f.workDays) : null,
              f.workStart && f.workEnd ? `${time(f.workStart)}–${time(f.workEnd)}` : null,
              f.commuteMinutes !== undefined
                ? f.commuteMinutes > 0
                  ? `${formatDuration(f.commuteMinutes)} commute`
                  : 'no commute'
                : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : null,
    sleep:
      f.currentBedtime && f.currentWake
        ? `${time(f.currentBedtime)} → ${time(f.currentWake)}` +
          (f.targetBedtime || f.targetWake
            ? `, moving to ${time(f.targetBedtime ?? f.currentBedtime)} → ${time(
                f.targetWake ?? f.currentWake,
              )}`
            : '')
        : null,
    study:
      f.weekdayStudyMinutes !== undefined && f.weekendStudyMinutes !== undefined
        ? [
            `${formatDuration(f.weekdayStudyMinutes)} weekdays`,
            `${formatDuration(f.weekendStudyMinutes)} weekends`,
            f.studyWindow ? `${f.studyWindow}s` : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : null,
    tracks:
      template && f.tracksConfirmed
        ? [
            ...template.tracks
              .filter((t) => !(f.dropTracks ?? []).includes(t.ref))
              .map((t) => t.title),
            ...(f.addTracks ?? []),
          ].join(', ') || 'None'
        : null,
    rest: f.restDays ? (f.restDays.length ? days(f.restDays) : 'None') : null,
    exercise:
      f.exercise === false
        ? 'None'
        : f.exercise
          ? [
              activityLabel(f.exerciseActivity),
              f.exerciseDays?.length
                ? days(f.exerciseDays)
                : f.exerciseSessions
                  ? `${f.exerciseSessions}× a week`
                  : null,
              f.exerciseTime ? time(f.exerciseTime) : null,
              f.exerciseMinutes ? formatDuration(f.exerciseMinutes) : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : null,
  };
  return SETUP_TOPICS.map((topic) => ({
    topic,
    label: TOPIC_LABEL[topic],
    value: missing.has(topic) && !value[topic] ? null : value[topic],
  }));
}
