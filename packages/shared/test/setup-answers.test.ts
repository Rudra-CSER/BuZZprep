import { describe, expect, it } from 'vitest';
import {
  answerFromMessage,
  applySetupUpdates,
  clarifyQuestion,
  isSkipReply,
  missingSetupTopics,
  parseBool,
  parseClock,
  parseDate,
  parseDays,
  parseMinutes,
  parseSetupValue,
  parseTemplate,
  setupConflicts,
  setupQuestion,
  stuckQuestion,
  typicalAnswer,
  type SetupFacts,
} from '../src/setup';

const ctx = { today: '2026-12-06' };

describe('reading answers the way people write them', () => {
  it('reads clock times with am/pm, night and morning words, and fillers', () => {
    const cases: [string, string | null][] = [
      ['2 am', '02:00'],
      ['2am', '02:00'],
      ['02:00 AM', '02:00'],
      ['2 a.m.', '02:00'],
      ['2 at night', '02:00'],
      ['11 at night', '23:00'],
      ['12 at night', '00:00'],
      ['around 7', '07:00'],
      ['at about 10:30', '10:30'],
      ['7.30', '07:30'],
      ['0730', '07:30'],
      ['7h30', '07:30'],
      ['7:30 in the morning', '07:30'],
      ['6 in the evening', '18:00'],
      ['12 pm', '12:00'],
      ['midnight', '00:00'],
      ["11 o'clock", '11:00'],
      ['23:00 hrs', '23:00'],
      ['14 pm', '14:00'],
      ['soon', null],
      ['25:00', null],
      ['after lunch', null],
    ];
    for (const [input, out] of cases) expect([input, parseClock(input)]).toEqual([input, out]);
  });

  it('reads durations, including spoken ones and ranges', () => {
    const cases: [string, number | null][] = [
      ['45 min each way', 45],
      ['45 each way', 45],
      ['an hour', 60],
      ['half an hour', 30],
      ['an hour and a half', 90],
      ['one and a half hours', 90],
      ['2-3 hours', 120],
      ['2 hrs a day', 120],
      ['about 90 minutes', 90],
      ['1 hour 30 minutes', 90],
      ['1h30', 90],
      ['two hours', 120],
      ['45 min a day', 45],
      ['a while', null],
    ];
    for (const [input, out] of cases) expect([input, parseMinutes(input)]).toEqual([input, out]);
  });

  it('reads days with words around them', () => {
    expect(parseDays('Mon, Wed, Fri.')).toEqual([1, 3, 5]);
    expect(parseDays('Sunday off')).toEqual([7]);
    expect(parseDays('No day off')).toEqual([]);
    expect(parseDays('no rest days')).toEqual([]);
    expect(parseDays('only weekends')).toEqual([6, 7]);
    expect(parseDays('I work Mon to Fri')).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays('sometimes')).toBeNull();
  });

  it('reads dates as people write them, and only unambiguous numeric ones', () => {
    expect(parseDate('2027-12-15')).toBe('2027-12-15');
    expect(parseDate('Dec 2027')).toBe('2027-12-31');
    expect(parseDate('by February 2028')).toBe('2028-02-29');
    expect(parseDate('15 Dec 2027')).toBe('2027-12-15');
    expect(parseDate('December 15th, 2027')).toBe('2027-12-15');
    expect(parseDate('2027-06')).toBe('2027-06-30');
    expect(parseDate('15/12/2027')).toBe('2027-12-15');
    expect(parseDate('05/06/2027')).toBeNull();
    expect(parseDate('2027-02-30')).toBeNull();
  });

  it('reads yes and no in many forms, and the names of the plans', () => {
    expect(parseBool('Yes, I do')).toBe(true);
    expect(parseBool('yep!')).toBe(true);
    expect(parseBool('haan')).toBe(true);
    expect(parseBool('No fixed hours')).toBe(false);
    expect(parseBool('nope')).toBe(false);
    expect(parseBool('maybe')).toBeNull();
    expect(parseTemplate('Switch careers')).toBe('career_transition');
    expect(parseTemplate('SDE interviews')).toBe('sde_interview');
    expect(parseTemplate('career transition')).toBe('career_transition');
    expect(parseTemplate('GATE CSE')).toBe('gate');
  });

  it('accepts what the model tends to send instead of the asked format', () => {
    const ok = (field: Parameters<typeof parseSetupValue>[0], value: string) =>
      parseSetupValue(field, value, ctx);
    expect(ok('deadlineMonths', '6 months')).toEqual({ ok: true, value: '2027-06-06' });
    expect(ok('deadlineMonths', 'a year')).toEqual({ ok: true, value: '2027-12-06' });
    expect(ok('deadline', 'December 2027')).toEqual({ ok: true, value: '2027-12-31' });
    expect(ok('exerciseSessions', '3 times a week')).toEqual({ ok: true, value: 3 });
    expect(ok('exerciseSessions', 'twice')).toEqual({ ok: true, value: 2 });
    expect(ok('commuteMinutes', 'none')).toEqual({ ok: true, value: 0 });
    expect(ok('commuteMinutes', 'work from home')).toEqual({ ok: true, value: 0 });
    expect(ok('weekdayStudyMinutes', '2')).toEqual({ ok: true, value: 120 });
    expect(ok('weekdayStudyMinutes', '90')).toEqual({ ok: true, value: 90 });
    expect(ok('weekendStudyMinutes', 'none')).toEqual({ ok: true, value: 0 });
    expect(ok('studyWindow', 'in the mornings before work')).toEqual({
      ok: true,
      value: 'morning',
    });
    expect(ok('skillLevel', 'beginner level')).toEqual({ ok: true, value: 'beginner' });
  });
});

describe('twelve-hour slips', () => {
  it('reads "10 to 6" at work as 10:00–18:00', () => {
    const { facts } = applySetupUpdates(
      { hasFixedWork: true },
      [
        { field: 'workStart', value: '10:00' },
        { field: 'workEnd', value: '06:00' },
      ],
      ctx,
    );
    expect(facts).toMatchObject({ workStart: '10:00', workEnd: '18:00' });
    expect(setupConflicts(facts)).toEqual([]);
  });

  it('leaves night shifts alone', () => {
    const { facts } = applySetupUpdates(
      {},
      [
        { field: 'workStart', value: '22:00' },
        { field: 'workEnd', value: '06:00' },
      ],
      ctx,
    );
    expect(facts.workEnd).toBe('06:00');
  });

  it('reads a bedtime of "11" with a 7:00 wake-up as 23:00', () => {
    const { facts } = applySetupUpdates(
      { currentWake: '07:00' },
      [{ field: 'currentBedtime', value: '11' }],
      ctx,
    );
    expect(facts.currentBedtime).toBe('23:00');
  });

  it('flags sleep longer than 14 hours that it cannot explain', () => {
    expect(setupConflicts({ currentBedtime: '17:00', currentWake: '09:00' })).toEqual([
      'More than 14 hours between bedtime and waking up; check am and pm.',
    ]);
  });
});

describe('questions the chat falls back on', () => {
  it('asks only for what is still missing, with answers that fit what is known', () => {
    const facts: SetupFacts = { templateKey: 'career_transition', currentBedtime: '02:00' };
    const sleep = missingSetupTopics(facts).find((m) => m.topic === 'sleep')!;
    const q = setupQuestion(sleep, facts, ctx);
    expect(q.text).toBe('And when do you usually wake up, after falling asleep around 02:00?');
    expect(q.quickReplies).toEqual(['09:00', '10:00', '11:00']);
    expect(q.asks).toEqual(['currentWake']);
  });

  it('gives two-part questions answers that cover both parts', () => {
    const facts: SetupFacts = { templateKey: 'sde_interview', hasFixedWork: true };
    const work = missingSetupTopics(facts).find((m) => m.topic === 'work')!;
    expect(setupQuestion(work, facts, ctx)).toMatchObject({
      text: 'Which days and hours do you have work, and how long is your commute each way?',
      quickReplies: [
        'Mon–Fri, 9–6, 30 min commute',
        'Mon–Fri, 10–7, no commute',
        'Mon–Sat, 9–5, 1 h commute',
      ],
    });
    const sleep = missingSetupTopics({}).find((m) => m.topic === 'sleep')!;
    expect(setupQuestion(sleep, {}, ctx).quickReplies[0]).toBe('23:00 → 07:00');
  });

  it('offers a way out on the third ask, with a typical value', () => {
    const facts: SetupFacts = { templateKey: 'sde_interview', currentBedtime: '02:00' };
    const sleep = missingSetupTopics(facts).find((m) => m.topic === 'sleep')!;
    const q = stuckQuestion(sleep, facts, ctx);
    expect(q.text).toMatch(/^I still need this\. Study time goes around it\. And when/);
    expect(q.text).toMatch(/I’ll go with 10:00 as your wake-up time; you can change it later\.$/);
    expect(q.quickReplies).toEqual(['09:00', '10:00', '11:00', 'Skip – use 10:00']);
  });

  it('has typical values for everything but the goal', () => {
    const facts: SetupFacts = { templateKey: 'sde_interview', hasFixedWork: true };
    const byTopic = Object.fromEntries(
      missingSetupTopics(facts).map((m) => [m.topic, typicalAnswer(m, facts, ctx)]),
    );
    expect(byTopic.timeline?.facts).toEqual({ deadline: '2027-06-06' });
    expect(byTopic.work?.facts).toEqual({
      workDays: [1, 2, 3, 4, 5],
      workStart: '09:00',
      workEnd: '18:00',
      commuteMinutes: 30,
    });
    expect(byTopic.sleep?.facts).toEqual({ currentBedtime: '00:30', currentWake: '08:00' });
    expect(byTopic.rest?.facts).toEqual({ restDays: [7] });
    expect(byTopic.exercise?.facts).toEqual({ exercise: false });
    expect(typicalAnswer({ topic: 'goal', fields: ['templateKey'] }, {}, ctx)).toBeNull();
  });

  it('knows "skip", "idk" and "you decide" from real answers', () => {
    for (const s of [
      'skip',
      'Skip – use 10:00',
      'idk',
      "I don't know",
      'not sure',
      'you decide',
      'Up to you!',
    ]) {
      expect([s, isSkipReply(s)]).toEqual([s, true]);
    }
    for (const s of ['no', 'none', '10', 'skipping breakfast is my thing', 'nothing on weekends']) {
      expect([s, isSkipReply(s)]).toEqual([s, false]);
    }
  });

  it('calls a placeholder subject a placeholder, and names the skill', () => {
    const career: SetupFacts = { templateKey: 'career_transition', targetRole: 'Cyber security' };
    const tracks = (f: SetupFacts) =>
      setupQuestion(
        missingSetupTopics(f).find((m) => m.topic === 'tracks')!,
        f,
        ctx,
      ).text;
    expect(tracks(career)).toBe(
      'Right now your plan covers Core skills, Portfolio projects and Job search. “Core skills” is only a placeholder: name the subjects you want instead, or keep these?',
    );
    expect(tracks({ ...career, addTracks: ['Networking'], dropTracks: ['core_skills'] })).toBe(
      'Right now your plan covers Portfolio projects, Job search and Networking. Keep these, or change any?',
    );
    expect(tracks({ templateKey: 'new_skill', skillName: 'Rust' })).toMatch(
      /^Right now your plan covers Rust.*Keep these, or change any\?$/,
    );
  });

  it('explains which value it could not read', () => {
    const facts: SetupFacts = { templateKey: 'gate' };
    const timeline = missingSetupTopics(facts).find((m) => m.topic === 'timeline')!;
    expect(clarifyQuestion('deadline', timeline, facts, ctx).text).toBe(
      'I couldn’t read the date from that. Could you give a date like 15 Dec 2027, or a duration like 6 months?',
    );
  });
});

describe('reading short answers when the model recorded nothing', () => {
  const read = (
    fields: Parameters<typeof answerFromMessage>[0],
    text: string,
    f: SetupFacts = {},
  ) => answerFromMessage(fields, text, f);

  it('reads a time for the one field asked', () => {
    expect(read(['currentWake'], '10')).toEqual([{ field: 'currentWake', value: '10' }]);
    expect(read(['currentWake'], 'not sure, maybe late?')).toEqual([]);
  });

  it('reads both sleep times, or one by the time of day', () => {
    expect(read(['currentBedtime', 'currentWake'], '23:00 → 07:00')).toEqual([
      { field: 'currentBedtime', value: '23:00' },
      { field: 'currentWake', value: '07:00' },
    ]);
    expect(read(['currentBedtime', 'currentWake'], 'sleep at 1am, up at 9')).toEqual([
      { field: 'currentBedtime', value: '01:00' },
      { field: 'currentWake', value: '09:00' },
    ]);
    expect(read(['currentBedtime', 'currentWake'], '02:00')).toEqual([
      { field: 'currentBedtime', value: '02:00' },
    ]);
    expect(read(['currentBedtime', 'currentWake'], '7:30')).toEqual([
      { field: 'currentWake', value: '07:30' },
    ]);
  });

  it('reads work days, hours and commute from one line', () => {
    const fields = ['workDays', 'workStart', 'workEnd', 'commuteMinutes'] as const;
    const updates = read([...fields], 'Mon, Wed, Fri 10-6, 45min', { hasFixedWork: true });
    expect(updates).toEqual([
      { field: 'workStart', value: '10:00' },
      { field: 'workEnd', value: '06:00' },
      { field: 'commuteMinutes', value: '45min' },
      { field: 'workDays', value: '1,3,5' },
    ]);
    // Applied, the end time becomes 18:00.
    const { facts } = applySetupUpdates({ hasFixedWork: true }, updates, ctx);
    expect(facts).toMatchObject({
      workDays: [1, 3, 5],
      workStart: '10:00',
      workEnd: '18:00',
      commuteMinutes: 45,
    });
    expect(read([...fields], 'Mon–Fri, 9–6, 30 min commute')).toHaveLength(4);
    expect(read(['commuteMinutes'], 'No commute')).toEqual([
      { field: 'commuteMinutes', value: '0' },
    ]);
  });

  it('reads study time for both kinds of day', () => {
    expect(
      read(['weekdayStudyMinutes', 'weekendStudyMinutes'], '2 h on work days, 4 h on days off'),
    ).toEqual([
      { field: 'weekdayStudyMinutes', value: '2 h on work days' },
      { field: 'weekendStudyMinutes', value: '4 h on days off' },
    ]);
    expect(
      read(['weekdayStudyMinutes', 'weekendStudyMinutes'], '5 hours on weekends and 1 on weekdays'),
    ).toEqual([
      { field: 'weekdayStudyMinutes', value: '1 on weekdays' },
      { field: 'weekendStudyMinutes', value: '5 hours on weekends' },
    ]);
  });

  it('reads exercise answers and taps', () => {
    expect(read(['exercise'], 'Gym 3× a week')).toEqual([{ field: 'exercise', value: 'yes' }]);
    expect(
      read(['exerciseActivity', 'exerciseSessions'], 'football twice a week', { exercise: true }),
    ).toEqual([
      { field: 'exerciseActivity', value: 'Football' },
      { field: 'exerciseSessions', value: '2' },
    ]);
    expect(read(['exercise'], 'No exercise')).toEqual([{ field: 'exercise', value: 'no' }]);
  });

  it('reads dates, durations, rest days, subjects and plan names', () => {
    expect(read(['deadline'], 'Dec 2027')).toEqual([{ field: 'deadline', value: '2027-12-31' }]);
    expect(read(['deadline'], 'In 6 months')).toEqual([
      { field: 'deadlineMonths', value: 'In 6 months' },
    ]);
    expect(read(['restDays'], 'Sunday off')).toEqual([{ field: 'restDays', value: 'Sunday off' }]);
    expect(read(['tracksConfirmed'], 'Keep them')).toEqual([
      { field: 'tracksConfirmed', value: 'yes' },
    ]);
    expect(read(['templateKey'], 'Switch careers')).toEqual([
      { field: 'templateKey', value: 'career_transition' },
    ]);
    expect(read(['targetRole'], 'CYBER SECURITY')).toEqual([
      { field: 'targetRole', value: 'CYBER SECURITY' },
    ]);
    expect(read(['targetRole'], 'not sure')).toEqual([]);
  });
});
