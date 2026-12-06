import { describe, expect, it } from 'vitest';
import { expandAgenda, type ActivityTemplate } from '../src/schedule';
import {
  onboardingAnswersSchema,
  TEMPLATE_KEYS,
  type OnboardingAnswers,
} from '../src/schemas/onboarding';
import { defaultAnswers, describeIssue, generatePlan } from '../src/templates/generate';
import { addDays } from '../src/time';

const TODAY = '2026-12-07'; // a Monday
const ZONE = 'Asia/Kolkata';

function answersFor(
  patch: (a: ReturnType<typeof defaultAnswers>) => void = () => {},
  key: (typeof TEMPLATE_KEYS)[number] = 'sde_interview',
): OnboardingAnswers {
  const a = defaultAnswers(key, { timezone: ZONE, today: TODAY });
  patch(a);
  return onboardingAnswersSchema.parse(a);
}

/** A week after any gradual bedtime shift has settled, as "Mon 19:00 Title (60)" lines. */
function week(answers: OnboardingAnswers) {
  const { bundle, issues } = generatePlan(answers);
  const activities: ActivityTemplate[] = bundle.schedule!.activities.map((a) => ({
    ...a,
    id: a.ref,
    blocking: a.blocking ?? true,
  }));
  const from = addDays(TODAY, 35); // Monday, five weeks later
  const agenda = expandAgenda({
    activities,
    from,
    to: addDays(from, 6),
    ctx: { zone: ZONE, dayBoundaryMinutes: 240 },
  });
  return { bundle, issues, agenda };
}

/** Pairs of blocking occurrences that overlap in time. */
function overlaps(agenda: ReturnType<typeof week>['agenda']) {
  const blocking = agenda.filter((o) => o.blocking);
  const out: string[] = [];
  for (let i = 0; i < blocking.length; i++) {
    for (let j = i + 1; j < blocking.length; j++) {
      const a = blocking[i]!;
      const b = blocking[j]!;
      if (a.start < b.end && b.start < a.end) out.push(`${a.date} ${a.title} × ${b.title}`);
    }
  }
  return out;
}

const day = (agenda: ReturnType<typeof week>['agenda'], offset: number) =>
  agenda
    .filter((o) => o.date === addDays(addDays(TODAY, 35), offset))
    .map((o) => `${o.startTime} ${o.title} (${o.durationMinutes})`);

describe('routine placement', () => {
  it('never double-books blocking time with default answers, for every template', () => {
    for (const key of TEMPLATE_KEYS) {
      const { agenda } = week(answersFor(() => {}, key));
      expect(overlaps(agenda), key).toEqual([]);
    }
  });

  it('reports instead of overlapping when the evening is too short for the study time', () => {
    const { agenda, issues } = week(
      answersFor((a) => {
        a.study.weekdayMinutes = 300;
        a.fitness.enabled = false;
      }),
    );
    expect(overlaps(agenda)).toEqual([]);
    const shortfall = issues.find((i) => i.kind === 'study_shortfall' && i.scope === 'weekday');
    expect(shortfall).toMatchObject({ days: [1, 2, 3, 4, 5], requestedMinutes: 300 });
    expect(describeIssue(shortfall!)).toMatch(
      /^Only 3h 30m of the 5h daily study time fits on Mon–Fri\.$/,
    );
  });

  it('keeps a fixed evening sport and moves that day’s study after it', () => {
    const { agenda, issues } = week(
      answersFor((a) => {
        a.work.end = '18:00';
        a.study.weekdayMinutes = 90;
        a.fitness = {
          enabled: true,
          activity: 'Football',
          sessionsPerWeek: 2,
          days: [2, 4],
          durationMinutes: 90,
          time: '19:00',
        };
      }),
    );
    expect(overlaps(agenda)).toEqual([]);
    expect(issues).toEqual([]);
    // Tuesday: football at 7, study starts 15 minutes after it ends.
    expect(day(agenda, 1)).toContain('19:00 Football (90)');
    expect(day(agenda, 1)).toContain('20:45 DSA deep work (55)');
    // Monday is unchanged: study right after the protected rest hour.
    expect(day(agenda, 0)).toContain('19:00 DSA deep work (55)');
    expect(day(agenda, 0).some((l) => l.includes('Football'))).toBe(false);
  });

  it('studies before work when mornings are preferred, and the rest after work', () => {
    const { agenda } = week(
      answersFor((a) => {
        a.sleep = {
          currentBedtime: '22:30',
          currentWake: '06:00',
          targetBedtime: '22:30',
          targetWake: '06:00',
          gradualShift: true,
        };
        a.study.preferredWindow = 'morning';
        a.study.weekdayMinutes = 120;
        a.fitness.enabled = false;
      }),
    );
    expect(overlaps(agenda)).toEqual([]);
    const monday = day(agenda, 0);
    // Planning 06:15, study from 06:45 until getting ready at 08:45.
    expect(monday).toContain('06:45 DSA deep work (120)');
    expect(monday.some((l) => l.includes('Light revision'))).toBe(false);
  });

  it('spreads exercise over days that have room and says when fewer fit', () => {
    const { agenda, issues } = week(answersFor(() => {}, 'gate'));
    expect(overlaps(agenda)).toEqual([]);
    const short = issues.find((i) => i.kind === 'exercise_short');
    expect(short).toMatchObject({ requested: 3 });
    expect(agenda.filter((o) => o.category === 'gym').length).toBe(
      short && short.kind === 'exercise_short' ? short.placed : 3,
    );
  });

  it('splits long weekend study with a lunch break', () => {
    const { agenda } = week(
      answersFor((a) => {
        a.study.weekendMinutes = 300;
      }),
    );
    const saturday = day(agenda, 5);
    expect(saturday).toContain('11:00 Weekend deep session (150)');
    expect(saturday).toContain('13:30 Lunch break (60)');
    expect(saturday).toContain('14:30 Weekend practice (150)');
  });

  it('does not schedule a fixed time outside waking hours', () => {
    const { agenda, issues } = week(
      answersFor((a) => {
        a.fitness = {
          enabled: true,
          activity: 'Running',
          sessionsPerWeek: 3,
          days: [1, 3, 5],
          durationMinutes: 45,
          time: '05:30',
        };
      }),
    );
    expect(agenda.some((o) => o.title === 'Running')).toBe(false);
    expect(issues).toContainEqual({
      kind: 'exercise_outside_day',
      days: [1, 3, 5],
      activity: 'Running',
      time: '05:30',
    });
  });

  it('moves morning planning after an early workout instead of reporting a clash', () => {
    const { agenda, issues } = week(
      answersFor((a) => {
        a.work.enabled = false;
        a.sleep = {
          currentBedtime: '23:00',
          currentWake: '06:30',
          targetBedtime: '23:00',
          targetWake: '06:30',
          gradualShift: true,
        };
        a.study.preferredWindow = 'morning';
        a.study.weekdayMinutes = 300;
        a.fitness = {
          enabled: true,
          activity: 'Yoga',
          sessionsPerWeek: 5,
          days: [1, 2, 3, 4, 5],
          durationMinutes: 30,
          time: '06:45',
        };
      }),
    );
    expect(issues).toEqual([]);
    expect(overlaps(agenda)).toEqual([]);
    const monday = day(agenda, 0);
    expect(monday.slice(0, 3)).toEqual([
      '06:45 Yoga (30)',
      '07:30 Morning planning & journal (15)',
      '07:45 DSA deep work (175)',
    ]);
    // A break in the morning is not "dinner".
    expect(monday).toContain('10:40 Short break (30)');
    // Saturday has no yoga, so planning stays right after waking.
    expect(day(agenda, 5)[0]).toBe('06:45 Morning planning & journal (15)');
  });

  it('reports a fixed time that clashes with work, and keeps it', () => {
    const { agenda, issues } = week(
      answersFor((a) => {
        a.fitness = {
          enabled: true,
          activity: 'Gym',
          sessionsPerWeek: 2,
          days: [2, 4],
          durationMinutes: 60,
          time: '13:00',
        };
      }),
    );
    expect(day(agenda, 1)).toContain('13:00 Gym (60)');
    expect(issues).toContainEqual({
      kind: 'exercise_clash',
      days: [2, 4],
      activity: 'Gym',
      time: '13:00',
      with: ['Work'],
    });
  });
});
