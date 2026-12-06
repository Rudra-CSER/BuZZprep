import { getTemplate } from '../templates/catalog';
import { addDays, addMinutesToTime, formatDuration, parseTime, type LocalDate } from '../time';
import { dateLabel, type MissingTopic, type SetupUpdate } from './facts';
import {
  parseBool,
  parseClock,
  parseDate,
  parseDays,
  parseMinutes,
  parseTemplate,
  SETUP_FIELDS,
  type SetupFacts,
  type SetupField,
} from './fields';

/**
 * What the setup chat falls back on when the model's reply can't be used as it is: the question
 * for each missing topic (worded for what is already known, with answers to tap), a typical value
 * when the user says "skip" or "I don't know", and a direct reading of short answers the model
 * failed to record. All of it exists so that the chat never asks the same thing again and again.
 */

export interface SetupQuestion {
  text: string;
  quickReplies: string[];
  /** The fields the question asks for. */
  asks: SetupField[];
}

interface Ctx {
  today: LocalDate;
}

const question = (text: string, quickReplies: string[], asks: SetupField[]): SetupQuestion => ({
  text,
  quickReplies,
  asks,
});

const hoursLater = (t: string, h: number) => addMinutesToTime(t, h * 60);

/** Words for "work" in questions: "Do you have classes on…". */
const workWord = (f: SetupFacts) => (f.workLabel ?? 'work').toLowerCase();

const usualMonths = (f: SetupFacts) =>
  f.templateKey ? getTemplate(f.templateKey).durationMonths : 6;

const monthsLabel = (n: number) => (n === 12 ? 'In 1 year' : `In ${n} months`);

/** The subjects the plan covers now: the template's, minus dropped ones, plus added ones. */
function subjectList(f: SetupFacts): string[] {
  if (!f.templateKey) return [...(f.addTracks ?? [])];
  const drop = new Set(f.dropTracks ?? []);
  // "Learn a new skill" names its one subject after the skill.
  const skill = f.templateKey === 'new_skill' ? f.skillName : undefined;
  return [
    ...getTemplate(f.templateKey)
      .tracks.filter((t) => !drop.has(t.ref))
      .map((t) => (skill && t.ref === 'skill' ? skill : t.title)),
    ...(f.addTracks ?? []),
  ];
}

const listText = (items: string[]) =>
  items.length <= 1
    ? (items[0] ?? '')
    : items.length <= 5
      ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
      : `${items.slice(0, 4).join(', ')} and ${items.length - 4} more`;

/** The question for a missing topic, worded for what is known, with answers to tap. */
export function setupQuestion(m: MissingTopic, f: SetupFacts, _ctx?: Ctx): SetupQuestion {
  const has = (k: SetupField) => m.fields.includes(k);
  switch (m.topic) {
    case 'goal':
      if (has('templateKey')) {
        return question(
          'What are you preparing for?',
          ['SDE interviews', 'GATE CSE', 'Learn a new skill', 'Switch careers'],
          m.fields,
        );
      }
      if (has('targetRole')) {
        return question(
          'Which field or role do you want to move into?',
          ['Cyber security', 'Data analytics', 'Product management', 'UI/UX design'],
          ['targetRole'],
        );
      }
      return question(
        'Which skill do you want to learn?',
        ['Python', 'Web development', 'UI design', 'Data analysis'],
        ['skillName'],
      );

    case 'timeline': {
      const months = [...new Set([usualMonths(f), 3, 6, 12])].slice(0, 3).sort((a, b) => a - b);
      return question(
        'By when do you want to be ready? A date or a rough duration both work.',
        months.map(monthsLabel),
        ['deadline'],
      );
    }

    case 'work': {
      if (has('hasFixedWork')) {
        return question(
          'Do you have a job, college or classes with fixed hours?',
          ['Yes', 'No fixed hours'],
          ['hasFixedWork'],
        );
      }
      const days = has('workDays');
      const hours = has('workStart') || has('workEnd');
      const commute = has('commuteMinutes');
      const commuteAsk = 'how long is your commute each way';
      if (days && hours) {
        return question(
          `Which days and hours do you have ${workWord(f)}${commute ? `, and ${commuteAsk}` : ''}?`,
          commute
            ? [
                'Mon–Fri, 9–6, 30 min commute',
                'Mon–Fri, 10–7, no commute',
                'Mon–Sat, 9–5, 1 h commute',
              ]
            : ['Mon–Fri, 9–6', 'Mon–Fri, 10–7', 'Mon–Sat, 9–5'],
          m.fields,
        );
      }
      if (days) {
        return question(
          `On which days do you have ${workWord(f)}${commute ? `, and ${commuteAsk}` : ''}?`,
          ['Mon–Fri', 'Mon–Sat', 'Mon, Wed, Fri'],
          m.fields,
        );
      }
      if (hours) {
        return question(
          `What time do you start and finish${commute ? `, and ${commuteAsk}` : ''}?`,
          ['9:00 to 18:00', '10:00 to 19:00', '9:00 to 17:00'],
          m.fields,
        );
      }
      return question(
        'How long is your commute each way?',
        ['No commute', '15 min', '30 min', '1 hour'],
        ['commuteMinutes'],
      );
    }

    case 'sleep': {
      const bed = has('currentBedtime');
      const wake = has('currentWake');
      if (bed && wake) {
        return question(
          'When do you usually fall asleep, and when do you wake up?',
          ['23:00 → 07:00', '00:00 → 08:00', '01:00 → 09:00', '02:00 → 10:00'],
          ['currentBedtime', 'currentWake'],
        );
      }
      if (wake && f.currentBedtime) {
        return question(
          `And when do you usually wake up, after falling asleep around ${f.currentBedtime}?`,
          [7, 8, 9].map((h) => hoursLater(f.currentBedtime!, h)),
          ['currentWake'],
        );
      }
      return question(
        f.currentWake
          ? `And when do you usually fall asleep, if you wake up around ${f.currentWake}?`
          : 'When do you usually fall asleep?',
        f.currentWake
          ? [9, 8, 7].map((h) => hoursLater(f.currentWake!, -h))
          : ['23:00', '00:00', '01:00', '02:00'],
        ['currentBedtime'],
      );
    }

    case 'study': {
      const working = f.hasFixedWork ? 'work days' : 'weekdays';
      const off = f.hasFixedWork ? 'days off' : 'weekends';
      if (has('weekdayStudyMinutes') && has('weekendStudyMinutes')) {
        return question(
          f.hasFixedWork
            ? 'How much time can you study on a work day, and on a day off?'
            : 'How much time can you study on a weekday, and on a weekend day?',
          [
            `1 h on ${working}, 3 h on ${off}`,
            `2 h on ${working}, 4 h on ${off}`,
            `3 h on ${working}, 6 h on ${off}`,
          ],
          ['weekdayStudyMinutes', 'weekendStudyMinutes'],
        );
      }
      if (has('weekdayStudyMinutes')) {
        return question(
          `How much time can you study on ${f.hasFixedWork ? 'a work day' : 'a weekday'}?`,
          ['1 h', '2 h', '3 h', '4 h'],
          ['weekdayStudyMinutes'],
        );
      }
      return question(
        `And on ${f.hasFixedWork ? 'a day off' : 'a weekend day'}, how much time can you study?`,
        ['2 h', '4 h', '6 h', 'None'],
        ['weekendStudyMinutes'],
      );
    }

    case 'tracks': {
      const subjects = subjectList(f);
      if (subjects.length === 0) {
        return question(
          'Which subjects do you want to study? Name a few, separated by commas.',
          [],
          ['addTracks', 'tracksConfirmed'],
        );
      }
      const template = f.templateKey ? getTemplate(f.templateKey) : undefined;
      const generic = template?.tracks.find(
        (t) =>
          t.ref === template.genericTrack &&
          !(f.dropTracks ?? []).includes(t.ref) &&
          !(t.ref === 'skill' && f.skillName),
      );
      return question(
        generic
          ? `Right now your plan covers ${listText(subjects)}. “${generic.title}” is only a placeholder: name the subjects you want instead, or keep these?`
          : `Right now your plan covers ${listText(subjects)}. Keep these, or change any?`,
        ['Keep them', 'Change them'],
        ['tracksConfirmed'],
      );
    }

    case 'rest':
      return question(
        'Do you want a day completely off from studying each week?',
        ['No day off', 'Sunday off', 'Saturday off'],
        ['restDays'],
      );

    case 'exercise': {
      if (has('exercise')) {
        return question(
          'Would you like exercise in your plan, like the gym, a sport, yoga or running?',
          ['Gym 3× a week', 'Running twice a week', 'Yoga every day', 'No exercise'],
          ['exercise'],
        );
      }
      if (has('exerciseActivity') && has('exerciseSessions')) {
        return question(
          'What kind of exercise, and how many times a week?',
          ['Gym 3× a week', 'Football twice a week', 'Yoga every day'],
          ['exerciseActivity', 'exerciseSessions'],
        );
      }
      if (has('exerciseActivity')) {
        return question(
          'What kind of exercise?',
          ['Gym', 'Running', 'Yoga', 'Football'],
          ['exerciseActivity'],
        );
      }
      return question(
        `How many times a week for ${(f.exerciseActivity ?? 'exercise').toLowerCase()}?`,
        ['Twice a week', '3 times a week', '5 times a week', 'Every day'],
        ['exerciseSessions'],
      );
    }
  }
}

/** Why a topic matters, for asking a third time. */
const WHY: Record<MissingTopic['topic'], string> = {
  goal: 'It decides which plan I build.',
  timeline: 'It sets the pace of the plan.',
  work: 'Study time goes around it.',
  sleep: 'Study time goes around it.',
  study: 'It sets how much goes into each day.',
  tracks: 'They are what you’ll study each day.',
  rest: 'Nothing gets scheduled on those days.',
  exercise: 'It gets its own slot in your day.',
};

/**
 * Asking about the same thing a third time: say why it matters and offer a way out ("Skip"), so
 * the chat can't go round in circles.
 */
export function stuckQuestion(m: MissingTopic, f: SetupFacts, ctx: Ctx): SetupQuestion {
  const q = setupQuestion(m, f, ctx);
  const typical = typicalAnswer(m, f, ctx);
  const skip = typical ? `Skip – use ${typical.short}` : null;
  return {
    text: `I still need this. ${WHY[m.topic]} ${q.text}${
      typical ? ` Or tap “Skip” and I’ll go with ${typical.label}; you can change it later.` : ''
    }`,
    quickReplies: [...q.quickReplies.slice(0, skip ? 3 : 4), ...(skip ? [skip] : [])],
    asks: q.asks,
  };
}

export interface TypicalAnswer {
  facts: SetupFacts;
  /** "00:30 → 08:00", for "I’ll go with …". */
  label: string;
  /** A shorter form for the quick reply. */
  short: string;
}

/**
 * A typical value for what is missing in a topic, for "skip", "I don't know" or "you decide".
 * Null for the goal: only the user can say what they prepare for.
 */
export function typicalAnswer(m: MissingTopic, f: SetupFacts, ctx: Ctx): TypicalAnswer | null {
  const has = (k: SetupField) => m.fields.includes(k);
  const typical = (facts: SetupFacts, label: string, short = label): TypicalAnswer => ({
    facts,
    label,
    short,
  });
  switch (m.topic) {
    case 'goal':
      return null;

    case 'timeline': {
      const months = usualMonths(f);
      const deadline = addDays(ctx.today, Math.round(months * 30.4));
      return typical(
        { deadline },
        `${months} months (until ${dateLabel(deadline)})`,
        `${months} months`,
      );
    }

    case 'work': {
      if (has('hasFixedWork')) return typical({ hasFixedWork: false }, 'no fixed hours');
      const facts: SetupFacts = {};
      const parts: string[] = [];
      if (has('workDays')) {
        facts.workDays = [1, 2, 3, 4, 5];
        parts.push('Mon–Fri');
      }
      if (has('workStart') || has('workEnd')) {
        facts.workStart = f.workStart ?? '09:00';
        facts.workEnd = f.workEnd ?? (f.workStart ? hoursLater(f.workStart, 9) : '18:00');
        parts.push(`${facts.workStart}–${facts.workEnd}`);
      }
      if (has('commuteMinutes')) {
        facts.commuteMinutes = 30;
        parts.push('a 30 min commute');
      }
      return typical(facts, parts.join(', '));
    }

    case 'sleep': {
      const bed = f.currentBedtime ?? (f.currentWake ? hoursLater(f.currentWake, -8) : '00:30');
      const wake = f.currentWake ?? hoursLater(bed, f.currentBedtime ? 8 : 7.5);
      const facts: SetupFacts = {};
      if (has('currentBedtime')) facts.currentBedtime = bed;
      if (has('currentWake')) facts.currentWake = wake;
      return has('currentBedtime') && has('currentWake')
        ? typical(facts, `${bed} → ${wake}`)
        : has('currentWake')
          ? typical(facts, `${wake} as your wake-up time`, wake)
          : typical(facts, `${bed} as your bedtime`, bed);
    }

    case 'study': {
      const defaults = getTemplate(f.templateKey ?? 'sde_interview').defaults;
      const facts: SetupFacts = {};
      const parts: string[] = [];
      if (has('weekdayStudyMinutes')) {
        facts.weekdayStudyMinutes = defaults.weekdayMinutes;
        parts.push(
          `${formatDuration(defaults.weekdayMinutes)} on ${f.hasFixedWork ? 'work days' : 'weekdays'}`,
        );
      }
      if (has('weekendStudyMinutes')) {
        facts.weekendStudyMinutes = defaults.weekendMinutes;
        parts.push(
          `${formatDuration(defaults.weekendMinutes)} on ${f.hasFixedWork ? 'days off' : 'weekends'}`,
        );
      }
      return typical(facts, parts.join(' and '), parts.map((p) => p.split(' ')[0]).join(' / '));
    }

    case 'tracks':
      return subjectList(f).length > 0
        ? typical({ tracksConfirmed: true }, 'the subjects as they are', 'these subjects')
        : null;

    case 'rest':
      return typical({ restDays: [7] }, 'Sunday as your day off', 'Sunday off');

    case 'exercise': {
      if (has('exercise')) return typical({ exercise: false }, 'no exercise');
      const facts: SetupFacts = {};
      if (has('exerciseActivity')) facts.exerciseActivity = 'Gym';
      if (has('exerciseSessions')) facts.exerciseSessions = 3;
      const what = (facts.exerciseActivity ?? f.exerciseActivity ?? 'exercise').toLowerCase();
      return typical(facts, `${what} 3 times a week`, `${what} 3× a week`);
    }
  }
}

/** "skip", "idk", "not sure", "you decide", "Skip – use 07:00"… */
export function isSkipReply(text: string): boolean {
  const s = text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^skip\b/.test(s)) return true;
  return /^(?:pass|next|idk|i dk|i don'?t know|dont know|don'?t know|not sure|i'?m not sure|no idea|no clue|dunno|you (?:decide|choose|pick)|up to you|your (?:choice|call)|anything|anything is fine|any|whatever|whatever works|doesn'?t matter|it doesn'?t matter|no preference|default|use (?:the )?default|(?:use )?(?:a )?typical(?: value| one)?|you tell me|not decided|haven'?t decided|no plan)$/.test(
    s,
  );
}

// ── Reading short answers directly ──────────────────────────────────────────────────────────

const CLOCK = String.raw`\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?\s?m\.?)?`;
const TIME_RANGE = new RegExp(`(${CLOCK})\\s*(?:-|–|—|→|->|to|till|until)\\s*(${CLOCK})`, 'i');

/** "23:00 → 07:00", "11pm-7am", "sleep at 1, up at 9" → [first, second]. */
function clockPair(text: string): [string, string] | null {
  const s = text
    .toLowerCase()
    .replace(
      /\b(?:i|usually|normally|sleep|asleep|fall|go to bed|bed|bedtime|wake|woke|waking|get|up|at|around|by|and then|then)\b/g,
      ' ',
    );
  const parts = s
    .split(/\s*(?:→|->|–|—|-|\bto\b|\btill\b|\buntil\b|\band\b|,|;|\/)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  const a = parseClock(parts[0]!);
  const b = parseClock(parts[1]!);
  return a && b ? [a, b] : null;
}

const OFF_DAY =
  /\b(?:week ?ends?|days? off|off days?|free days?|holidays?|sat(?:urday)?s?|sun(?:day)?s?)\b/;
const WORK_DAY = /\b(?:week ?days?|work ?days?|working days?|office days?|mon(?:day)?s?)\b/;

/** "2 h on work days, 4 h on days off", "1h weekdays and 3h weekends", "2 and 4" → [weekday, weekend]. */
function durationPair(text: string): [string, string] | null {
  const parts = text
    .toLowerCase()
    .split(/\s*(?:,|;|\band\b|\/|&|\|)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  if (parts.some((p) => parseMinutes(p) === null)) return null;
  const [a, b] = parts as [string, string];
  const swapped = (OFF_DAY.test(a) && !OFF_DAY.test(b)) || (WORK_DAY.test(b) && !WORK_DAY.test(a));
  return swapped ? [b, a] : [a, b];
}

const ACTIVITIES: Record<string, string> = {
  gym: 'Gym',
  weights: 'Gym',
  workout: 'Workout',
  running: 'Running',
  run: 'Running',
  jogging: 'Jogging',
  walking: 'Walking',
  walk: 'Walking',
  yoga: 'Yoga',
  football: 'Football',
  soccer: 'Football',
  cricket: 'Cricket',
  badminton: 'Badminton',
  tennis: 'Tennis',
  'table tennis': 'Table tennis',
  basketball: 'Basketball',
  volleyball: 'Volleyball',
  swimming: 'Swimming',
  swim: 'Swimming',
  cycling: 'Cycling',
  hiit: 'HIIT',
  pilates: 'Pilates',
  dance: 'Dance',
  dancing: 'Dance',
  boxing: 'Boxing',
  'martial arts': 'Martial arts',
  calisthenics: 'Calisthenics',
  climbing: 'Climbing',
  hiking: 'Hiking',
  squash: 'Squash',
  kabaddi: 'Kabaddi',
  hockey: 'Hockey',
  skating: 'Skating',
};

function findActivity(s: string): string | null {
  const names = Object.keys(ACTIVITIES).sort((a, b) => b.length - a.length);
  const hit = names.find((n) => new RegExp(`\\b${n}\\b`).test(s));
  return hit ? ACTIVITIES[hit]! : null;
}

/** "3× a week", "twice", "every day" anywhere in the answer → sessions a week. */
function findCount(s: string): number | null {
  if (/\b(?:every ?day|daily)\b/.test(s)) return 7;
  if (/\btwice\b/.test(s)) return 2;
  if (/\bonce\b/.test(s)) return 1;
  if (/\bthrice\b/.test(s)) return 3;
  const m = /\b(\d)\s*(?:x|×|times?|days?|sessions?)(?![a-z])/.exec(s);
  return m ? Number(m[1]) : null;
}

const KEEP_WORDS =
  /^(?:keep|keep (?:them|it|these|those|as is)|looks? good|sounds good|fine|that'?s fine|all good|good|great|perfect|ok|okay|go ahead)\b/;

/**
 * The fields the last question asked for, read straight from a short answer: used when the
 * model's turn recorded nothing for them (it said "Got it" and forgot, or misread a tapped
 * reply). Only answers that can't be misread: times, days, durations, dates, yes and no.
 */
export function answerFromMessage(
  fields: readonly SetupField[],
  message: string,
  f: SetupFacts,
): SetupUpdate[] {
  const text = message.trim();
  if (!text || text.length > 80 || text.includes('?')) return [];
  const missing = fields.filter((k) => (f as Record<string, unknown>)[k] === undefined);
  if (missing.length === 0) return [];
  const want = (k: SetupField) => missing.includes(k);
  const out: SetupUpdate[] = [];
  const set = (field: SetupField, value: string) => out.push({ field, value });
  const lower = text.toLowerCase();

  if (want('currentBedtime') && want('currentWake')) {
    const pair = clockPair(text);
    if (pair) {
      set('currentBedtime', pair[0]);
      set('currentWake', pair[1]);
    } else {
      // One time for "when do you sleep and wake up?": evening and night times are bedtimes.
      const one = parseClock(text);
      if (one) {
        const m = parseTime(one);
        if (m >= 18 * 60 || m < 4 * 60) set('currentBedtime', one);
        else if (m < 13 * 60) set('currentWake', one);
      }
    }
    return out;
  }

  if (want('weekdayStudyMinutes') && want('weekendStudyMinutes')) {
    const pair = durationPair(text);
    if (pair) {
      set('weekdayStudyMinutes', pair[0]);
      set('weekendStudyMinutes', pair[1]);
    }
    return out;
  }

  if (want('workDays') || want('workStart') || want('workEnd') || want('commuteMinutes')) {
    let rest = ` ${lower} `;
    const range = TIME_RANGE.exec(rest);
    if (range && (want('workStart') || want('workEnd'))) {
      const start = parseClock(range[1]!);
      const end = parseClock(range[2]!);
      if (start && end) {
        set('workStart', start);
        set('workEnd', end);
      }
    }
    if (range) rest = rest.replace(range[0], ' ');
    const commute =
      /\b(no commute|wfh|work from home|remote)\b/.exec(rest) ??
      /(\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m)(?![a-z]))/.exec(rest);
    if (commute) {
      if (want('commuteMinutes'))
        set('commuteMinutes', commute[1]!.startsWith('no') ? '0' : commute[1]!);
      rest = rest.replace(commute[0], ' ');
    }
    rest = rest
      .replace(/\b(?:commute|each way|one way|travel|office|hours|from|at)\b/g, ' ')
      .trim();
    if (want('workDays') && rest) {
      const days = parseDays(rest);
      if (days && days.length > 0) set('workDays', days.join(','));
    }
    if (missing.length === 1 && want('commuteMinutes') && out.length === 0) {
      if (parseMinutes(text) !== null) set('commuteMinutes', text);
    }
    return out.filter((u) => want(u.field as SetupField));
  }

  if (want('exercise') || want('exerciseActivity') || want('exerciseSessions')) {
    if (want('exercise') && /^(?:no|none|nope|nah|no exercise|not now|not really)\b/.test(lower)) {
      set('exercise', 'no');
      return out;
    }
    const activity = findActivity(lower);
    const count = findCount(lower);
    if (want('exercise') && (activity || parseBool(text) === true)) set('exercise', 'yes');
    if (want('exerciseActivity') && activity) set('exerciseActivity', activity);
    if (want('exerciseSessions')) {
      if (count !== null) set('exerciseSessions', String(count));
      else if (missing.length === 1 && /^\d$/.test(text)) set('exerciseSessions', text);
    }
    return out;
  }

  for (const field of missing) {
    const spec = SETUP_FIELDS[field];
    switch (spec.kind) {
      case 'bool': {
        let b = parseBool(text);
        if (b === null && field === 'tracksConfirmed' && KEEP_WORDS.test(lower)) b = true;
        if (b === null && field === 'hasFixedWork' && /^no fixed\b/.test(lower)) b = false;
        if (b !== null) set(field, b ? 'yes' : 'no');
        break;
      }
      case 'time':
        if (parseClock(text)) set(field, text);
        break;
      case 'days':
        if (parseDays(text)) set(field, text);
        break;
      case 'minutes':
        if (parseMinutes(text) !== null || /^none$/i.test(text)) set(field, text);
        break;
      case 'date': {
        const date = parseDate(text);
        if (date) set('deadline', date);
        else if (
          /\d|\b(?:a|one|six|three|twelve)\b/.test(lower) &&
          /\b(?:months?|years?|weeks?|mo|yrs?)\b/.test(lower)
        ) {
          set('deadlineMonths', text);
        }
        break;
      }
      case 'template': {
        const key = parseTemplate(text);
        if (key) set(field, key);
        break;
      }
      case 'text':
        // A role or skill named in a few words ("CYBER SECURITY", "Rust").
        if (
          (field === 'targetRole' || field === 'skillName') &&
          missing.length === 1 &&
          /^[\p{L}][\p{L}+#./&\- ]{1,40}$/u.test(text) &&
          text.split(/\s+/).length <= 4 &&
          parseBool(text) === null &&
          !isSkipReply(text)
        ) {
          set(field, text);
        }
        break;
      default:
        break;
    }
  }
  return out;
}

// ── When a value couldn't be read ───────────────────────────────────────────────────────────

const FIELD_NAMES: Partial<Record<SetupField, string>> = {
  deadline: 'the date',
  deadlineMonths: 'how long you have',
  workDays: 'which days you work',
  workStart: 'when you start',
  workEnd: 'when you finish',
  commuteMinutes: 'how long your commute is',
  currentBedtime: 'your bedtime',
  currentWake: 'your wake-up time',
  weekdayStudyMinutes: 'how long you can study on a work day',
  weekendStudyMinutes: 'how long you can study on a day off',
  restDays: 'which days you want off',
  exerciseSessions: 'how many times a week',
  hasFixedWork: 'whether you have fixed hours',
  tracksConfirmed: 'whether to keep these subjects',
  exercise: 'whether you want exercise',
};

/** The model reported a value for an asked field that couldn't be read: ask for it plainly. */
export function clarifyQuestion(
  field: SetupField,
  m: MissingTopic,
  f: SetupFacts,
  ctx: Ctx,
): SetupQuestion {
  const name = FIELD_NAMES[field] ?? 'that';
  const base = setupQuestion(m, f, ctx);
  const kind = SETUP_FIELDS[field].kind;
  const example =
    kind === 'time'
      ? 'Could you write it as a time, like 23:30 or 7 am?'
      : kind === 'date' || kind === 'months'
        ? 'Could you give a date like 15 Dec 2027, or a duration like 6 months?'
        : kind === 'days'
          ? 'Could you list the days, like Mon, Wed, Fri or Mon–Fri?'
          : kind === 'minutes'
            ? 'Could you give it in minutes or hours, like 45 min or 2 h?'
            : kind === 'count'
              ? 'How many times a week, as a number?'
              : kind === 'bool'
                ? 'Is that a yes or a no?'
                : base.text;
  const quick =
    kind === 'bool'
      ? ['Yes', 'No']
      : kind === 'count'
        ? ['2', '3', '5', 'Every day']
        : base.quickReplies;
  return {
    text: `I couldn’t read ${name} from that. ${example}`,
    quickReplies: quick,
    asks: base.asks,
  };
}
