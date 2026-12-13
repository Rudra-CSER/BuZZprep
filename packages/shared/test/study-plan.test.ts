import { describe, expect, it } from 'vitest';
import {
  applyStudyPlan,
  expandAgenda,
  findStudySlot,
  parseStudyPlanText,
  planCatchUp,
  pomodoroPhases,
  pomodoroSessionMinutes,
  resolvePomodoro,
  revisionMinutesFor,
  studyPlanDetail,
  studyPlanNote,
  type StudyDay,
} from '../src/schedule';
import { addDays } from '../src/time';
import { act, eveningRoutine, IST } from './fixtures';

const TODAY = '2026-11-16';

function days(
  from: string,
  n: number,
  over: (d: StudyDay, i: number) => Partial<StudyDay> = () => ({}),
) {
  return Array.from({ length: n }, (_, i) => {
    const date = addDays(from, i);
    const base: StudyDay = {
      date,
      plannedMinutes: 60,
      doneMinutes: date < TODAY ? 60 : null,
      mode: 'normal',
      hasStudy: true,
    };
    return { ...base, ...over(base, i) };
  });
}

describe('planCatchUp', () => {
  it('adds nothing when every day went to plan', () => {
    const plan = planCatchUp(days('2026-11-10', 10), TODAY);
    expect(plan.extras).toEqual({});
    expect(plan.owedMinutes).toBe(0);
  });

  it('pays a missed hour back 15 minutes a day instead of all at once', () => {
    const history = days('2026-11-14', 8, (d) =>
      d.date === '2026-11-15' ? { doneMinutes: 0 } : {},
    );
    const plan = planCatchUp(history, TODAY);
    expect(plan.extras).toEqual({
      '2026-11-16': { catchUpMinutes: 15, vacationMinutes: 0 },
      '2026-11-17': { catchUpMinutes: 15, vacationMinutes: 0 },
      '2026-11-18': { catchUpMinutes: 15, vacationMinutes: 0 },
      '2026-11-19': { catchUpMinutes: 15, vacationMinutes: 0 },
    });
    expect(plan.owedMinutes).toBe(0);
  });

  it('never adds more than 30 minutes of catch-up to one day', () => {
    const history = days('2026-11-12', 10, (d) => (d.date < TODAY ? { doneMinutes: 0 } : {}));
    const plan = planCatchUp(history, TODAY);
    for (const extra of Object.values(plan.extras)) {
      expect(extra.catchUpMinutes).toBeLessThanOrEqual(30);
    }
    expect(plan.extras[TODAY]?.catchUpMinutes).toBe(30);
  });

  it('skips light days and leaves their shortfall for later', () => {
    const history = days('2026-11-14', 6, (d) =>
      d.date === '2026-11-14'
        ? { doneMinutes: 0 }
        : d.date === '2026-11-15'
          ? { mode: 'low_energy', doneMinutes: 30 }
          : d.date === TODAY
            ? { energy: 2 }
            : {},
    );
    const plan = planCatchUp(history, TODAY);
    expect(plan.extras[TODAY]).toBeUndefined();
    // 60 missed on the 14th and 30 on the low-energy 15th: two steps a day.
    expect(plan.extras['2026-11-17']).toEqual({ catchUpMinutes: 30, vacationMinutes: 0 });
  });

  it('counts extra study as paying back early', () => {
    const history = days('2026-11-13', 5, (d) =>
      d.date === '2026-11-13'
        ? { doneMinutes: 0 }
        : d.date === '2026-11-14'
          ? { doneMinutes: 120 }
          : {},
    );
    expect(planCatchUp(history, TODAY).extras).toEqual({});
  });

  it('forgives missed time after a week', () => {
    const history = days('2026-11-01', 20, (d) =>
      d.date === '2026-11-01' ? { doneMinutes: 0, hasStudy: true } : {},
    );
    // The 1st is paid 15 a day on the 2nd–5th, so nothing is left by today either way.
    expect(planCatchUp(history, TODAY).owedMinutes).toBe(0);
    const unpaid = days('2026-11-01', 20, (d) =>
      d.date === '2026-11-01'
        ? { doneMinutes: 0 }
        : d.date < '2026-11-10'
          ? { hasStudy: false, plannedMinutes: 0, doneMinutes: 0 }
          : {},
    );
    expect(planCatchUp(unpaid, TODAY).extras).toEqual({});
  });

  it('spreads a vacation evenly up to the deadline, keeping the deadline', () => {
    const history = days('2026-11-12', 20, (d) =>
      d.date >= '2026-11-12' && d.date <= '2026-11-15' ? { mode: 'vacation', doneMinutes: 0 } : {},
    );
    const plan = planCatchUp(history, TODAY, { deadline: '2026-11-27' });
    // 4 days × 60 min = 240 min over the 12 days from the 16th to the 27th = 20 min a day.
    expect(plan.extras[TODAY]).toEqual({ catchUpMinutes: 0, vacationMinutes: 20 });
    expect(plan.extras['2026-11-27']).toEqual({ catchUpMinutes: 0, vacationMinutes: 20 });
    expect(plan.extras['2026-11-28']).toBeUndefined();
    expect(plan.owedMinutes).toBe(0);
  });

  it('plans a vacation that is still ahead', () => {
    const plan = planCatchUp(
      days(TODAY, 14, (d) =>
        d.date >= '2026-11-18' && d.date <= '2026-11-19' ? { mode: 'vacation' } : {},
      ),
      TODAY,
      { deadline: '2026-11-25' },
    );
    expect(plan.extras[TODAY]).toBeUndefined();
    expect(plan.extras['2026-11-20']).toEqual({ catchUpMinutes: 0, vacationMinutes: 20 });
  });
});

describe('revisionMinutesFor', () => {
  it('revises 10 minutes in a normal session and 20 in a long one', () => {
    expect(revisionMinutesFor(20)).toBe(0);
    expect(revisionMinutesFor(60)).toBe(10);
    expect(revisionMinutesFor(120)).toBe(20);
  });
});

describe('Pomodoro styles', () => {
  it('has the classic and deep ratios', () => {
    expect(resolvePomodoro({ style: 'classic' })).toMatchObject({
      focusMinutes: 25,
      shortBreakMinutes: 5,
    });
    expect(resolvePomodoro({ style: 'deep' })).toMatchObject({
      focusMinutes: 50,
      shortBreakMinutes: 10,
    });
  });

  it('builds four 25/5 rounds into two hours of a custom session', () => {
    const own = resolvePomodoro({
      style: 'custom',
      focusMinutes: 25,
      breakMinutes: 5,
      roundsBeforeLongBreak: 4,
    });
    expect(pomodoroSessionMinutes(4, own)).toBe(120);
    const shape = pomodoroPhases(120, resolvePomodoro({ style: 'deep' })).map(
      (p) => `${p.kind[0]}${p.endMinute - p.startMinute}`,
    );
    expect(shape).toEqual(['f50', 'b10', 'f60']);
  });
});

describe('parseStudyPlanText', () => {
  it('reads common ways of saying a plan', () => {
    expect(parseStudyPlanText('2 hours, done by 11')).toEqual({
      targetMinutes: 120,
      endBy: '23:00',
    });
    expect(parseStudyPlanText('90 min deep')).toEqual({
      targetMinutes: 90,
      pomodoro: { style: 'deep' },
    });
    expect(parseStudyPlanText('4 rounds of 25/5')).toEqual({
      targetMinutes: 120,
      pomodoro: { style: 'classic' },
    });
    expect(parseStudyPlanText('1.5h 30/5 till 10:30 pm')).toEqual({
      targetMinutes: 90,
      pomodoro: { style: 'custom', focusMinutes: 30, breakMinutes: 5 },
      endBy: '22:30',
    });
  });

  it('returns null when it understands nothing', () => {
    expect(parseStudyPlanText('whatever feels right')).toBeNull();
  });
});

describe('applyStudyPlan', () => {
  const FRI = '2026-11-13';
  const agenda = () => expandAgenda({ activities: eveningRoutine(), from: FRI, to: FRI, ctx: IST });

  it('adds catch-up to the last study session without running into the next block', () => {
    const before = agenda();
    const after = applyStudyPlan(before, {
      extras: { [FRI]: { catchUpMinutes: 15, vacationMinutes: 0 } },
      dayPlans: {},
      today: FRI,
      ctx: IST,
    });
    const sd = after.find((o) => o.activityId === 'sd')!;
    const was = before.find((o) => o.activityId === 'sd')!;
    expect(sd.studyPlan?.catchUpMinutes).toBeLessThanOrEqual(15);
    const next = after.find(
      (o) => Date.parse(o.start) >= Date.parse(was.end) && o.blocking && o.key !== sd.key,
    );
    if (next) expect(Date.parse(sd.end)).toBeLessThanOrEqual(Date.parse(next.start));
  });

  it("meets the day's own target and labels the revision", () => {
    const after = applyStudyPlan(agenda(), {
      extras: {},
      dayPlans: { [FRI]: { targetMinutes: 45, pomodoro: { style: 'deep' } } },
      studiedSubjects: { [addDays(FRI, -1)]: ['DSA'] },
      today: FRI,
      ctx: IST,
    });
    const study = after.filter((o) => o.studyPlan);
    expect(study.reduce((t, o) => t + o.durationMinutes, 0)).toBe(45);
    expect(study[0]!.studyPlan).toMatchObject({
      reviseSubjects: ['DSA'],
      revisionMinutes: 10,
      pomodoro: { style: 'deep' },
    });
  });

  it('leaves past days alone', () => {
    const before = agenda();
    expect(
      applyStudyPlan(before, {
        extras: { [FRI]: { catchUpMinutes: 30, vacationMinutes: 0 } },
        dayPlans: {},
        today: addDays(FRI, 1),
        ctx: IST,
      }),
    ).toBe(before);
  });

  it('works with a one-off study session', () => {
    const once = act({
      id: 'x',
      title: 'Study',
      category: 'dsa',
      startTime: '20:00',
      durationMinutes: 30,
      recurrence: { freq: 'once', date: FRI },
    });
    const out = applyStudyPlan(expandAgenda({ activities: [once], from: FRI, to: FRI, ctx: IST }), {
      extras: {},
      dayPlans: { [FRI]: { targetMinutes: 120 } },
      today: FRI,
      ctx: IST,
    });
    expect(out[0]!.durationMinutes).toBe(120);
    expect(out[0]!.studyPlan?.targetDeltaMinutes).toBe(90);
  });
});

describe('findStudySlot', () => {
  const FRI = '2026-11-13';
  const agenda = () => expandAgenda({ activities: eveningRoutine(), from: FRI, to: FRI, ctx: IST });

  it('finds free time that overlaps nothing blocking', () => {
    const list = agenda();
    const slot = findStudySlot({ agenda: list, date: FRI, minutes: 60, ctx: IST })!;
    expect(slot.durationMinutes).toBe(60);
    const start = Date.parse(`${FRI}T${slot.startTime}:00+05:30`);
    const end = start + 60 * 60_000;
    for (const o of list.filter((x) => x.blocking && x.durationMinutes > 0)) {
      expect(end <= Date.parse(o.start) || start >= Date.parse(o.end)).toBe(true);
    }
  });

  it('finishes by the chosen time', () => {
    const slot = findStudySlot({
      agenda: [],
      date: FRI,
      minutes: 90,
      ctx: IST,
      endBy: '22:00',
    })!;
    expect(slot).toEqual({ startTime: '20:30', durationMinutes: 90 });
  });

  it('studies early for morning people', () => {
    const slot = findStudySlot({
      agenda: [],
      date: FRI,
      minutes: 30,
      ctx: IST,
      prefer: 'morning',
      avoid: [{ start: '23:00', end: '07:00' }],
    })!;
    expect(slot).toEqual({ startTime: '07:00', durationMinutes: 30 });
  });
});

describe('study plan notes', () => {
  const plan = {
    targetDeltaMinutes: 0,
    catchUpMinutes: 15,
    vacationMinutes: 20,
    revisionMinutes: 10,
    reviseSubjects: ['DSA'],
    pomodoro: null,
  };

  it('says how much was added', () => {
    expect(studyPlanNote({ studyPlan: plan })).toBe('+35 min catch-up');
    expect(studyPlanNote({ studyPlan: null })).toBeNull();
    expect(studyPlanDetail({ studyPlan: plan })).toBe(
      'Includes 15 min to catch up on missed study, 20 min from your vacation. Starts with 10 min revising DSA.',
    );
  });
});
