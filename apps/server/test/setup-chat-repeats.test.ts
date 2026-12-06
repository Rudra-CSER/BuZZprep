import type { SetupFacts, SetupField } from '@buzzprep/shared';
import { describe, expect, it } from 'vitest';
import type { JsonRequest, JsonWriter } from '../src/modules/ai/providers/types';
import {
  runSetupTurn,
  setupChatRequestSchema,
  type SetupChatTurn,
} from '../src/modules/onboarding/setup-chat.service';

/**
 * The setup chat must never go round in circles: these tests give it a model that forgets to
 * record answers, sends values in odd formats, asks again for what was just answered, or says
 * the same thing over and over, and check that the chat still moves on.
 */

type Reply = Record<string, unknown> | ((request: JsonRequest) => Record<string, unknown>);

class FakeModel implements JsonWriter {
  readonly provider = 'fake';
  readonly label = 'Fake';
  readonly model = 'fake-setup';
  calls: JsonRequest[] = [];
  constructor(private readonly reply: Reply) {}
  async generateJson(request: JsonRequest) {
    this.calls.push(request);
    const out = typeof this.reply === 'function' ? this.reply(request) : this.reply;
    return {
      understood: '',
      updates: [],
      reply: '',
      quickReplies: [],
      asking: [],
      done: false,
      ...out,
    };
  }
}

const noWait = async () => {};
const today = '2026-12-06';

/** Where the user in the screenshot was: everything up to the bedtime is known. */
const atSleep: SetupFacts = {
  templateKey: 'career_transition',
  targetRole: 'Cyber security',
  deadline: '2027-12-15',
  hasFixedWork: true,
  workDays: [1, 3, 5],
  workStart: '10:00',
  workEnd: '18:00',
  commuteMinutes: 45,
  currentBedtime: '02:00',
};

type Line = { role: 'user' | 'assistant'; text: string; asks?: SetupField[] };

function turnInput(facts: SetupFacts, lines: Line[]) {
  return setupChatRequestSchema.parse({ messages: lines, facts, timezone: 'Asia/Kolkata', today });
}

const askWake: Line = {
  role: 'assistant',
  text: 'Got it, you sleep at 02:00. What time do you usually wake up now?',
  asks: ['currentWake'],
};

describe('the setup chat moves on', () => {
  it('reads a short answer the model forgot to record, instead of asking again', async () => {
    const model = new FakeModel({
      reply: 'What time do you usually wake up?',
      asking: ['currentWake'],
    });
    const out = await runSetupTurn(
      model,
      turnInput(atSleep, [askWake, { role: 'user', text: '10' }]),
      null,
      noWait,
    );
    expect(out.facts.currentWake).toBe('10:00');
    expect(out.reply).toBe('Got it. How much time can you study on a work day, and on a day off?');
    expect(out.asks).toEqual(['weekdayStudyMinutes', 'weekendStudyMinutes']);
    expect(out.quickReplies[0]).toBe('1 h on work days, 3 h on days off');
  });

  it('asks only for the missing part, not again for what was just given', async () => {
    const facts = { ...atSleep, currentBedtime: undefined };
    const model = new FakeModel({
      updates: [{ field: 'currentBedtime', value: '02:00' }],
      reply: 'What time do you usually go to bed and wake up now?',
      asking: ['currentBedtime', 'currentWake'],
      quickReplies: ['05:00', '06:00'],
    });
    const out = await runSetupTurn(
      model,
      turnInput(facts, [
        {
          role: 'assistant',
          text: 'What time do you usually go to bed and wake up now?',
          asks: ['currentBedtime', 'currentWake'],
        },
        { role: 'user', text: '02:00' },
      ]),
      null,
      noWait,
    );
    expect(out.facts.currentBedtime).toBe('02:00');
    expect(out.reply).toBe('And when do you usually wake up, after falling asleep around 02:00?');
    expect(out.quickReplies).toEqual(['09:00', '10:00', '11:00']);
  });

  it('keeps a good model reply as it is', async () => {
    const model = new FakeModel({
      updates: [{ field: 'currentWake', value: '10:00' }],
      reply: 'Thanks! How much can you study on a work day, and on a day off?',
      asking: ['weekdayStudyMinutes', 'weekendStudyMinutes'],
      quickReplies: ['2 h and 4 h'],
    });
    const out = await runSetupTurn(
      model,
      turnInput(atSleep, [askWake, { role: 'user', text: '10am' }]),
      null,
      noWait,
    );
    expect(out.reply).toBe('Thanks! How much can you study on a work day, and on a day off?');
    expect(out.quickReplies).toEqual(['2 h and 4 h']);
  });

  it('says which value it could not read, instead of a "Got it" that drops it', async () => {
    const facts: SetupFacts = { templateKey: 'gate' };
    const model = new FakeModel({
      updates: [{ field: 'deadline', value: 'next summer' }],
      reply: 'Great! Do you have a job or classes with fixed hours?',
      asking: ['hasFixedWork'],
    });
    const out = await runSetupTurn(
      model,
      turnInput(facts, [
        { role: 'assistant', text: 'By when do you want to be ready?', asks: ['deadline'] },
        { role: 'user', text: 'next summer' },
      ]),
      null,
      noWait,
    );
    expect(out.facts.deadline).toBeUndefined();
    expect(out.reply).toBe(
      'I couldn’t read the date from that. Could you give a date like 15 Dec 2027, or a duration like 6 months?',
    );
    expect(out.asks).toEqual(['deadline']);
  });

  it('accepts the formats models drift into ("6 months", "3 times a week")', async () => {
    const model = new FakeModel({
      updates: [{ field: 'deadlineMonths', value: '6 months' }],
      reply: 'Do you have a job or classes with fixed hours?',
      asking: ['hasFixedWork'],
    });
    const out = await runSetupTurn(
      model,
      turnInput({ templateKey: 'gate' }, [
        { role: 'assistant', text: 'By when?', asks: ['deadline'] },
        { role: 'user', text: 'in about 6 months' },
      ]),
      null,
      noWait,
    );
    expect(out.facts.deadline).toBe('2027-06-06');
    expect(out.reply).toBe('Do you have a job or classes with fixed hours?');
  });

  it('takes a typical value for "skip" or "idk", without asking the model', async () => {
    const model = new FakeModel({ reply: 'unused' });
    const out = await runSetupTurn(
      model,
      turnInput(atSleep, [askWake, { role: 'user', text: 'idk' }]),
      null,
      noWait,
    );
    expect(model.calls).toHaveLength(0);
    expect(out.facts.currentWake).toBe('10:00');
    expect(out.reply).toBe(
      'OK, I’ll go with 10:00 as your wake-up time for now; you can change it any time.\n\nHow much time can you study on a work day, and on a day off?',
    );
  });

  it('offers "Skip" on the third ask and uses a typical value on the fourth', async () => {
    const stubborn = new FakeModel({ reply: 'When do you wake up?', asking: ['currentWake'] });
    const third = await runSetupTurn(
      stubborn,
      turnInput(atSleep, [
        askWake,
        { role: 'user', text: 'hmm' },
        { role: 'assistant', text: 'When do you wake up?', asks: ['currentWake'] },
        { role: 'user', text: 'depends on the day really' },
      ]),
      null,
      noWait,
    );
    expect(third.reply).toMatch(/^I still need this\. Study time goes around it\./);
    expect(third.quickReplies.at(-1)).toBe('Skip – use 10:00');

    const fourth = await runSetupTurn(
      stubborn,
      turnInput(atSleep, [
        askWake,
        { role: 'user', text: 'hmm' },
        { role: 'assistant', text: 'When do you wake up?', asks: ['currentWake'] },
        { role: 'user', text: 'depends on the day really' },
        { role: 'assistant', text: third.reply, asks: third.asks },
        { role: 'user', text: 'it varies a lot' },
      ]),
      null,
      noWait,
    );
    expect(fourth.facts.currentWake).toBe('10:00');
    expect(fourth.reply).toMatch(/^I’ll go with 10:00 as your wake-up time for now/);
    expect(fourth.asks).toEqual(['weekdayStudyMinutes', 'weekendStudyMinutes']);
  });

  it('treats the same words as last time as a repeat', async () => {
    const model = new FakeModel({
      reply: 'Got it, you sleep at 02:00. What time do you usually wake up now?',
    });
    const out = await runSetupTurn(
      model,
      turnInput(atSleep, [askWake, { role: 'user', text: 'it changes every day' }]),
      null,
      noWait,
    );
    expect(out.reply).toMatch(/^I still need this\./);
  });

  it('reads a whole work answer the model forgot, with 10-6 as 10:00 to 18:00', async () => {
    const facts: SetupFacts = { templateKey: 'gate', deadline: '2027-12-15', hasFixedWork: true };
    const model = new FakeModel({ reply: 'Which days do you work?', asking: ['workDays'] });
    const out = await runSetupTurn(
      model,
      turnInput(facts, [
        {
          role: 'assistant',
          text: 'What days do you work and what hours? Also, how long is your commute each way?',
          asks: ['workDays', 'workStart', 'workEnd', 'commuteMinutes'],
        },
        { role: 'user', text: 'Mon, Wed, Fri 10-6, 45min' },
      ]),
      null,
      noWait,
    );
    expect(out.facts).toMatchObject({
      workDays: [1, 3, 5],
      workStart: '10:00',
      workEnd: '18:00',
      commuteMinutes: 45,
    });
    expect(out.reply).toBe('Got it. When do you usually fall asleep, and when do you wake up?');
  });

  it('remembers plan problems the user is fine with, and stops bringing them up', async () => {
    const crowded: SetupFacts = {
      ...atSleep,
      currentWake: '10:00',
      weekdayStudyMinutes: 480,
      weekendStudyMinutes: 240,
      tracksConfirmed: true,
      restDays: [7],
      exercise: false,
    };
    const first = new FakeModel({ reply: 'x' });
    await runSetupTurn(
      first,
      turnInput(crowded, [
        { role: 'assistant', text: 'Hi' },
        { role: 'user', text: 'ok' },
      ]),
      null,
      noWait,
    );
    expect(first.calls[0]!.user).toMatch(/Plan problems:\n- /);

    const accept = new FakeModel({
      updates: [{ field: 'keepPlan', value: 'yes' }],
      reply: 'Alright, it stays as it is. Your plan is below.',
      done: true,
    });
    const out = await runSetupTurn(
      accept,
      turnInput(crowded, [
        { role: 'assistant', text: 'Only part fits…' },
        { role: 'user', text: 'fine as it is' },
      ]),
      null,
      noWait,
    );
    expect(out.done).toBe(true);
    expect(out.facts.acceptedProblems?.length).toBeGreaterThan(0);
    expect(out.facts).not.toHaveProperty('keepPlan');

    const later = new FakeModel({ reply: 'Sure.' });
    await runSetupTurn(
      later,
      turnInput(out.facts, [
        { role: 'assistant', text: out.reply },
        { role: 'user', text: 'thanks' },
      ]),
      null,
      noWait,
    );
    expect(later.calls[0]!.user).toContain('Plan problems:\nNone.');
    expect(later.calls[0]!.user).not.toContain('acceptedProblems');
  });

  it('tells the model what its last question asked for, and ignores unknown names', async () => {
    const model = new FakeModel({ reply: 'And how much can you study?' });
    await runSetupTurn(
      model,
      turnInput(atSleep, [
        {
          role: 'assistant',
          text: 'When do you wake up?',
          asks: ['currentWake', 'isAdmin' as SetupField],
        },
        { role: 'user', text: 'sometime' },
      ]),
      null,
      noWait,
    );
    expect(model.calls[0]!.user).toContain('Your last question asked for: currentWake\n');
  });
});

// ── Whole conversations ─────────────────────────────────────────────────────────────────────

/** What the user answers, by what the last reply asked for. */
function userAnswer(asks: readonly string[]): string {
  const has = (k: string) => asks.includes(k);
  if (has('templateKey')) return 'Switch careers';
  if (has('targetRole')) return 'CYBER SECURITY';
  if (has('deadline')) return 'Dec 2027';
  if (has('hasFixedWork')) return 'yes';
  if (has('workDays') || has('workStart') || has('commuteMinutes'))
    return 'Mon, Wed, Fri 10-6, 45min';
  if (has('currentBedtime')) return '02:00';
  if (has('currentWake')) return '10';
  if (has('weekdayStudyMinutes') || has('weekendStudyMinutes'))
    return '2 h on work days, 4 h on days off';
  if (has('tracksConfirmed')) return 'Keep them';
  if (has('restDays')) return 'Sunday off';
  if (has('exercise')) return 'I want to play something';
  if (has('exerciseActivity') || has('exerciseSessions')) return 'football twice a week';
  return 'ok';
}

/** What a sloppy model records for each answer: odd formats, and nothing at all for "10". */
const SLOPPY_UPDATES: Record<string, { field: string; value: string }[]> = {
  'Switch careers': [{ field: 'templateKey', value: 'career_transition' }],
  'CYBER SECURITY': [{ field: 'targetRole', value: 'Cyber security' }],
  'Dec 2027': [{ field: 'deadline', value: 'December 2027' }],
  yes: [{ field: 'hasFixedWork', value: 'yes' }],
  'Mon, Wed, Fri 10-6, 45min': [
    { field: 'workDays', value: 'Mon, Wed, Fri' },
    { field: 'workStart', value: '10' },
    { field: 'workEnd', value: '6' },
    { field: 'commuteMinutes', value: '45 minutes each way' },
  ],
  '02:00': [{ field: 'currentBedtime', value: '02:00' }],
  '10': [],
  '2 h on work days, 4 h on days off': [
    { field: 'weekdayStudyMinutes', value: '2' },
    { field: 'weekendStudyMinutes', value: '4 hours' },
  ],
  'Keep them': [{ field: 'tracksConfirmed', value: 'yes' }],
  'Sunday off': [{ field: 'restDays', value: 'Sunday' }],
  'I want to play something': [{ field: 'exercise', value: 'yes' }],
  'football twice a week': [
    { field: 'exerciseActivity', value: 'Football' },
    { field: 'exerciseSessions', value: 'twice a week' },
  ],
};

/** The model's view: the first "Still needed" line of the prompt, from before its own updates. */
function firstStillNeeded(prompt: string): string[] {
  const line = /Still needed \(in asking order\):\n- \w+: ([^\n]+)/.exec(prompt);
  return line ? line[1]!.split(', ') : [];
}
const latestMessage = (prompt: string) => /<message>\n([\s\S]*?)\n<\/message>/.exec(prompt)![1]!;

async function converse(
  model: FakeModel,
  answer: (asks: readonly string[]) => string,
  maxTurns: number,
) {
  let facts: SetupFacts = {};
  const lines: Line[] = [
    { role: 'assistant', text: 'Hi! What are you preparing for?', asks: ['templateKey'] },
  ];
  let out: SetupChatTurn | null = null;
  for (let i = 0; i < maxTurns && !out?.done; i++) {
    lines.push({ role: 'user', text: answer(lines.at(-1)!.asks ?? []) });
    out = await runSetupTurn(model, turnInput(facts, lines), 'Rudra', noWait);
    lines.push({ role: 'assistant', text: out.reply, asks: out.asks });
    facts = out.facts;
  }
  return { out: out!, lines, facts };
}

/** The longest run of assistant messages asking for exactly the same fields. */
function longestRepeat(lines: Line[]) {
  let longest = 0;
  let run = 0;
  let prev = '';
  for (const l of lines.filter((x) => x.role === 'assistant')) {
    const key = [...(l.asks ?? [])].sort().join(',');
    run = key && key === prev ? run + 1 : 1;
    prev = key;
    longest = Math.max(longest, run);
  }
  return longest;
}

describe('whole conversations', () => {
  it('finishes with a sloppy model, one answer per question', async () => {
    let call = 0;
    const sloppy = new FakeModel((request) => {
      call += 1;
      const pending = firstStillNeeded(request.user);
      const message = latestMessage(request.user);
      // Every fourth turn it claims to be done; otherwise it asks what was missing before
      // its own updates, which is often the thing just answered.
      return {
        updates: SLOPPY_UPDATES[message] ?? [],
        reply:
          call % 4 === 0
            ? 'All done, your plan is ready!'
            : `Could you tell me your ${pending.join(' and ')}?`,
        asking: call % 4 === 0 ? [] : pending,
        done: call % 4 === 0,
      };
    });
    const { out, lines, facts } = await converse(sloppy, userAnswer, 20);
    expect(out.done).toBe(true);
    // One user answer per step: goal (2), timeline, work (2), sleep (2), study, subjects, rest
    // and exercise (2), even though the model got a third of them wrong.
    expect(lines.filter((l) => l.role === 'user')).toHaveLength(12);
    expect(longestRepeat(lines)).toBeLessThan(3);
    expect(facts).toMatchObject({
      templateKey: 'career_transition',
      targetRole: 'Cyber security',
      deadline: '2027-12-31',
      workDays: [1, 3, 5],
      workStart: '10:00',
      workEnd: '18:00',
      commuteMinutes: 45,
      currentBedtime: '02:00',
      currentWake: '10:00',
      weekdayStudyMinutes: 120,
      weekendStudyMinutes: 240,
      tracksConfirmed: true,
      restDays: [7],
      exercise: true,
      exerciseActivity: 'Football',
      exerciseSessions: 2,
    });
  });

  it('still finishes when the model records nothing and the answers make no sense', async () => {
    const stubborn = new FakeModel((request) => {
      const pending = firstStillNeeded(request.user);
      return { reply: `Could you tell me your ${pending.join(' and ')}?`, asking: pending };
    });
    // Sensible answers for the goal (only the user can say it), nonsense for the rest.
    const answer = (asks: readonly string[]) =>
      asks.includes('templateKey')
        ? 'Switch careers'
        : asks.includes('targetRole')
          ? 'CYBER SECURITY'
          : 'hmm, let me think';
    const { out, lines } = await converse(stubborn, answer, 40);
    expect(out.done).toBe(true);
    // At most four asks per topic: the question, a second try, "Skip" offered, then a typical value.
    expect(longestRepeat(lines)).toBeLessThanOrEqual(3);
    expect(lines.some((l) => l.text.startsWith('I’ll go with'))).toBe(true);
  });
});
