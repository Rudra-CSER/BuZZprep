import { describe, expect, it } from 'vitest';
import { onboardingAnswersSchema } from '../src/schemas/onboarding';
import {
  answersFromSetupFacts,
  applySetupUpdates,
  missingSetupTopics,
  parseClock,
  parseDays,
  parseMinutes,
  sanitizeSetupFacts,
  setupConflicts,
  setupFactsFromAnswers,
  summarizeSetupFacts,
  type SetupFacts,
} from '../src/setup';
import { generatePlan } from '../src/templates/generate';

const ctx = { today: '2026-12-06', timezone: 'Asia/Kolkata' };

/** Everything the chat needs, as a user might have answered it. */
const complete: SetupFacts = {
  templateKey: 'sde_interview',
  goalTitle: 'SDE-2 at a product company',
  deadline: '2027-06-30',
  hasFixedWork: true,
  workDays: [1, 2, 3, 4, 5],
  workStart: '10:00',
  workEnd: '19:00',
  commuteMinutes: 40,
  currentBedtime: '01:00',
  currentWake: '08:30',
  weekdayStudyMinutes: 120,
  weekendStudyMinutes: 240,
  tracksConfirmed: true,
  restDays: [7],
  exercise: true,
  exerciseActivity: 'football',
  exerciseSessions: 3,
};

describe('parsing chat values', () => {
  it('reads clock times in common forms', () => {
    expect(parseClock('21:30')).toBe('21:30');
    expect(parseClock('9:30 pm')).toBe('21:30');
    expect(parseClock('9pm')).toBe('21:00');
    expect(parseClock('12 am')).toBe('00:00');
    expect(parseClock('7')).toBe('07:00');
    expect(parseClock('noon')).toBe('12:00');
    expect(parseClock('25:00')).toBeNull();
    expect(parseClock('soon')).toBeNull();
  });

  it('reads day lists, ranges and words', () => {
    expect(parseDays('Mon-Fri')).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays('monday to friday')).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays('Sat and Sun')).toEqual([6, 7]);
    expect(parseDays('weekends')).toEqual([6, 7]);
    expect(parseDays('1,3,5')).toEqual([1, 3, 5]);
    expect(parseDays('Fri-Mon')).toEqual([1, 5, 6, 7]);
    expect(parseDays('daily')).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(parseDays('none')).toEqual([]);
    expect(parseDays('sometimes')).toBeNull();
  });

  it('reads durations', () => {
    expect(parseMinutes('90')).toBe(90);
    expect(parseMinutes('1.5h')).toBe(90);
    expect(parseMinutes('2 hours')).toBe(120);
    expect(parseMinutes('1h 30m')).toBe(90);
    expect(parseMinutes('45 min')).toBe(45);
    expect(parseMinutes('a while')).toBeNull();
  });
});

describe('applySetupUpdates', () => {
  it('applies valid values and rejects the rest, field by field', () => {
    const { facts, applied, rejected } = applySetupUpdates(
      {},
      [
        { field: 'templateKey', value: 'gate' },
        { field: 'workStart', value: '9:30 am' },
        { field: 'workEnd', value: 'after lunch' },
        { field: 'commuteMinutes', value: '900' },
        { field: 'hackTheServer', value: 'yes' },
        { field: 'deadlineMonths', value: '6' },
      ],
      ctx,
    );
    expect(facts).toEqual({ templateKey: 'gate', workStart: '09:30', deadline: '2027-06-06' });
    expect(applied).toEqual(['templateKey', 'workStart', 'deadline']);
    expect(rejected.map((r) => r.field)).toEqual(['hackTheServer', 'workEnd', 'commuteMinutes']);
  });

  it('records an implied answer: "I want to play something" means exercise, not gym', () => {
    // What the model reports for "gym or no gym?" → "I want to play something".
    const { facts } = applySetupUpdates({}, [{ field: 'exercise', value: 'yes' }], ctx);
    expect(facts.exercise).toBe(true);
    expect(missingSetupTopics(facts).find((m) => m.topic === 'exercise')?.fields).toEqual([
      'exerciseActivity',
      'exerciseSessions',
    ]);
  });

  it('clears subject choices when the template changes, and clears values on "none"', () => {
    const start: SetupFacts = {
      templateKey: 'sde_interview',
      dropTracks: ['cs_fundamentals'],
      tracksConfirmed: true,
      exerciseTime: '19:00',
    };
    const { facts } = applySetupUpdates(
      start,
      [
        { field: 'templateKey', value: 'frontend_interview' },
        { field: 'exerciseTime', value: 'none' },
      ],
      ctx,
    );
    expect(facts).toEqual({ templateKey: 'frontend_interview' });
  });

  it('validates subject refs against the (new) template', () => {
    const { facts, rejected } = applySetupUpdates(
      {},
      [
        { field: 'dropTracks', value: 'system_design' },
        { field: 'templateKey', value: 'sde_interview' },
      ],
      ctx,
    );
    expect(facts.dropTracks).toEqual(['system_design']);
    expect(rejected).toEqual([]);
  });

  it('starts over on request but keeps the time zone', () => {
    const { facts } = applySetupUpdates(
      { ...complete, timezone: 'Europe/Berlin' },
      [
        { field: 'startOver', value: 'yes' },
        { field: 'templateKey', value: 'new_skill' },
      ],
      ctx,
    );
    expect(facts).toEqual({ timezone: 'Europe/Berlin', templateKey: 'new_skill' });
  });

  it('rejects dates in the past', () => {
    const { rejected } = applySetupUpdates({}, [{ field: 'deadline', value: '2026-01-01' }], ctx);
    expect(rejected[0]?.reason).toMatch(/after today/);
  });
});

describe('missingSetupTopics', () => {
  it('asks every topic in order at the start and nothing once complete', () => {
    expect(missingSetupTopics({}).map((m) => m.topic)).toEqual([
      'goal',
      'timeline',
      'work',
      'sleep',
      'study',
      'tracks',
      'rest',
      'exercise',
    ]);
    expect(missingSetupTopics(complete)).toEqual([]);
  });

  it('asks for hours only when there is fixed work', () => {
    expect(missingSetupTopics({ hasFixedWork: false }).some((m) => m.topic === 'work')).toBe(false);
    expect(
      missingSetupTopics({ hasFixedWork: true }).find((m) => m.topic === 'work')?.fields,
    ).toEqual(['workDays', 'workStart', 'workEnd', 'commuteMinutes']);
  });

  it('flags contradictions', () => {
    expect(
      setupConflicts({ hasFixedWork: true, workStart: '09:00', workEnd: '09:00' }),
    ).toHaveLength(1);
    expect(setupConflicts(complete)).toEqual([]);
  });
});

describe('answersFromSetupFacts', () => {
  it('builds valid answers that keep what the user said', () => {
    const answers = onboardingAnswersSchema.parse(answersFromSetupFacts(complete, ctx));
    expect(answers.timezone).toBe('Asia/Kolkata');
    expect(answers.work).toMatchObject({ start: '10:00', end: '19:00', commuteMinutes: 40 });
    // No target given: keep the current sleep times instead of a generic 23:30–07:00.
    expect(answers.sleep).toMatchObject({ targetBedtime: '01:00', targetWake: '08:30' });
    expect(answers.reminders.quietHours).toMatchObject({ start: '01:15', end: '08:15' });
    expect(answers.study).toMatchObject({ weekdayMinutes: 120, morningRevisionMinutes: 0 });
    expect(answers.fitness).toMatchObject({
      enabled: true,
      activity: 'Football',
      sessionsPerWeek: 3,
    });
  });

  it('turns the facts into a plan with the user’s sport, not a gym', () => {
    // Before waking up (08:30): reported, not scheduled.
    const early = generatePlan(
      onboardingAnswersSchema.parse(
        answersFromSetupFacts({ ...complete, exerciseTime: '07:00' }, ctx),
      ),
    );
    expect(early.issues.map((i) => i.kind)).toEqual(['exercise_outside_day']);

    const answers = onboardingAnswersSchema.parse(
      answersFromSetupFacts({ ...complete, exerciseMinutes: 45 }, ctx),
    );
    const { bundle, issues } = generatePlan(answers);
    expect(issues).toEqual([]);
    const exercise = bundle.schedule!.activities.filter((a) => a.category === 'gym');
    expect(exercise.length).toBeGreaterThan(0);
    expect(exercise.every((a) => a.title === 'Football' && a.durationMinutes === 45)).toBe(true);
    expect(bundle.habits.some((h) => h.name === 'Football')).toBe(true);
    expect(bundle.habits.some((h) => h.name === 'Gym')).toBe(false);
  });

  it('names the "new skill" subject after the skill, and asks for it', () => {
    expect(missingSetupTopics({ templateKey: 'new_skill' })[0]).toEqual({
      topic: 'goal',
      fields: ['skillName'],
    });
    const answers = onboardingAnswersSchema.parse(
      answersFromSetupFacts({ ...complete, templateKey: 'new_skill', skillName: 'Rust' }, ctx),
    );
    expect(answers.tracks.map((t) => t.title)).toEqual(['Rust']);
    expect(answers.goal.title).toBe('SDE-2 at a product company');
    const { bundle } = generatePlan(answers);
    expect(bundle.schedule!.activities.some((a) => a.title === 'Rust deep work')).toBe(true);
    expect(setupFactsFromAnswers(answers).skillName).toBe('Rust');
  });

  it('adds custom subjects and drops template ones', () => {
    const answers = onboardingAnswersSchema.parse(
      answersFromSetupFacts(
        { ...complete, dropTracks: ['cs_fundamentals'], addTracks: ['Low-level design'] },
        ctx,
      ),
    );
    expect(answers.tracks.filter((t) => t.enabled).map((t) => t.ref)).toEqual([
      'dsa',
      'system_design',
      'custom_low_level_design',
    ]);
  });

  it('round-trips through saved answers', () => {
    const answers = onboardingAnswersSchema.parse(answersFromSetupFacts(complete, ctx));
    const again = onboardingAnswersSchema.parse(
      answersFromSetupFacts(setupFactsFromAnswers(answers), ctx),
    );
    expect(again).toEqual(answers);
    expect(missingSetupTopics(setupFactsFromAnswers(answers))).toEqual([]);
  });
});

describe('summaries and sanitizing', () => {
  it('describes what is known, topic by topic', () => {
    const lines = summarizeSetupFacts(complete);
    expect(lines.find((l) => l.topic === 'work')?.value).toBe(
      'Mon–Fri · 10:00 AM–7:00 PM · 40m commute',
    );
    expect(lines.find((l) => l.topic === 'exercise')?.value).toBe('Football · 3× a week');
    expect(summarizeSetupFacts({}).every((l) => l.value === null)).toBe(true);
  });

  it('drops invalid fields from untrusted facts', () => {
    expect(
      sanitizeSetupFacts({
        workStart: '99:99',
        exerciseSessions: 3,
        evil: '<script>',
        restDays: [7],
      }),
    ).toEqual({ exerciseSessions: 3, restDays: [7] });
    expect(sanitizeSetupFacts('nope')).toEqual({});
  });
});
