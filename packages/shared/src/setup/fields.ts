import { z } from 'zod';
import { SKILL_LEVELS, type SkillLevel, type Weekday } from '../constants';
import {
  localDateSchema,
  localTimeSchema,
  refSchema,
  timezoneSchema,
  weekdaysSchema,
} from '../schemas/common';
import { TEMPLATE_KEYS, type TemplateKey } from '../schemas/onboarding';
import { getTemplate, TEMPLATES } from '../templates/catalog';
import { addDays, isLocalDate, isValidZone, type LocalDate, type LocalTime } from '../time';

/**
 * The facts the setup chat collects, one field at a time. The model never writes onboarding
 * answers directly: it reports `{ field, value }` updates as plain strings, which are parsed
 * and validated here, and the answers are then built deterministically (see facts.ts).
 */

/** Topics in the order the chat asks about them. */
export const SETUP_TOPICS = [
  'goal',
  'timeline',
  'work',
  'sleep',
  'study',
  'tracks',
  'rest',
  'exercise',
] as const;
export type SetupTopic = (typeof SETUP_TOPICS)[number];

type FieldKind =
  | 'template'
  | 'text'
  | 'list'
  | 'date'
  | 'months'
  | 'bool'
  | 'days'
  | 'time'
  | 'minutes'
  | 'count'
  | 'window'
  | 'level'
  | 'tracks'
  | 'zone';

interface FieldSpec {
  /** null: optional extras that belong to no question. */
  topic: SetupTopic | null;
  kind: FieldKind;
  /** What the value means, for the model. */
  hint: string;
  min?: number;
  max?: number;
  maxItems?: number;
  /** Days fields only: "none" is a valid answer (an empty list). */
  allowEmpty?: boolean;
  /** Minutes fields only: a bare small number ("2") means hours. */
  smallMeansHours?: boolean;
}

export const SETUP_FIELDS = {
  templateKey: { topic: 'goal', kind: 'template', hint: 'the closest plan template key' },
  goalTitle: {
    topic: 'goal',
    kind: 'text',
    max: 120,
    hint: 'short name of their goal in their own words, e.g. "SDE-2 offer at a product company"',
  },
  skillName: {
    topic: 'goal',
    kind: 'text',
    max: 60,
    hint: 'for new_skill only: the skill they want to learn, e.g. "Rust" or "UI design"',
  },
  targetRole: {
    topic: 'goal',
    kind: 'text',
    max: 80,
    hint: 'the role or field they aim for, e.g. "SOC analyst" or "Cyber security"; for career_transition this is the field they switch into',
  },
  targetCompanies: {
    topic: 'goal',
    kind: 'list',
    max: 60,
    maxItems: 20,
    hint: 'companies they named, separated by ";"',
  },
  stretchCompanies: {
    topic: 'goal',
    kind: 'list',
    max: 60,
    maxItems: 20,
    hint: 'dream companies they are reaching for, separated by ";"',
  },
  deadline: { topic: 'timeline', kind: 'date', hint: 'when they want to be ready, YYYY-MM-DD' },
  deadlineMonths: {
    topic: 'timeline',
    kind: 'months',
    min: 1,
    max: 36,
    hint: 'instead of deadline, when they give a duration: months from today',
  },
  hasFixedWork: {
    topic: 'work',
    kind: 'bool',
    hint: '"yes" if a job, college or classes take fixed hours on fixed days',
  },
  workLabel: {
    topic: 'work',
    kind: 'text',
    max: 30,
    hint: 'what to call it, e.g. "Work", "College", "Classes"',
  },
  workDays: { topic: 'work', kind: 'days', hint: 'the days they work' },
  workStart: { topic: 'work', kind: 'time', hint: 'when work starts' },
  workEnd: { topic: 'work', kind: 'time', hint: 'when work ends' },
  commuteMinutes: {
    topic: 'work',
    kind: 'minutes',
    min: 0,
    max: 240,
    hint: 'one-way commute in minutes; 0 when they work from home',
  },
  currentBedtime: { topic: 'sleep', kind: 'time', hint: 'when they usually fall asleep now' },
  currentWake: { topic: 'sleep', kind: 'time', hint: 'when they usually wake up now' },
  targetBedtime: {
    topic: 'sleep',
    kind: 'time',
    hint: 'only if they want a different bedtime: the one to move towards',
  },
  targetWake: {
    topic: 'sleep',
    kind: 'time',
    hint: 'only if they want a different wake-up time: the one to move towards',
  },
  weekdayStudyMinutes: {
    topic: 'study',
    kind: 'minutes',
    min: 0,
    max: 900,
    hint: 'study minutes per working day (Mon–Fri without a job)',
    smallMeansHours: true,
  },
  weekendStudyMinutes: {
    topic: 'study',
    kind: 'minutes',
    min: 0,
    max: 900,
    hint: 'study minutes per free day (usually the weekend)',
    smallMeansHours: true,
  },
  studyWindow: { topic: 'study', kind: 'window', hint: '"morning" or "evening"' },
  morningRevisionMinutes: {
    topic: 'study',
    kind: 'minutes',
    min: 0,
    max: 120,
    hint: 'optional short revision each morning, on top of the study time',
  },
  skillLevel: {
    topic: 'tracks',
    kind: 'level',
    hint: '"beginner", "intermediate" or "advanced", overall',
  },
  skillNotes: {
    topic: 'tracks',
    kind: 'text',
    max: 500,
    hint: 'what they already know, briefly, in their words',
  },
  tracksConfirmed: {
    topic: 'tracks',
    kind: 'bool',
    hint: '"yes" once they accepted the list of subjects (after any changes)',
  },
  dropTracks: {
    topic: 'tracks',
    kind: 'tracks',
    hint: 'refs of template subjects to leave out, separated by ";"',
  },
  addTracks: {
    topic: 'tracks',
    kind: 'list',
    max: 60,
    maxItems: 6,
    hint: 'extra subjects to add, separated by ";"',
  },
  restDays: {
    topic: 'rest',
    kind: 'days',
    allowEmpty: true,
    hint: 'days with no studying at all; "none" when they want none',
  },
  exercise: {
    topic: 'exercise',
    kind: 'bool',
    hint: '"yes" if they want exercise, a sport or any physical activity in the plan',
  },
  exerciseActivity: {
    topic: 'exercise',
    kind: 'text',
    max: 40,
    hint: 'what it is, e.g. "Gym", "Football", "Badminton", "Yoga", "Running"',
  },
  exerciseSessions: { topic: 'exercise', kind: 'count', min: 1, max: 7, hint: 'sessions a week' },
  exerciseDays: { topic: 'exercise', kind: 'days', hint: 'specific days, only if they named them' },
  exerciseTime: {
    topic: 'exercise',
    kind: 'time',
    hint: 'fixed start time, only if they named one',
  },
  exerciseMinutes: {
    topic: 'exercise',
    kind: 'minutes',
    min: 10,
    max: 240,
    hint: 'length of one session in minutes',
  },
  quietStart: {
    topic: null,
    kind: 'time',
    hint: 'start of quiet hours for notifications, only if they bring it up',
  },
  quietEnd: { topic: null, kind: 'time', hint: 'end of quiet hours' },
  timezone: {
    topic: null,
    kind: 'zone',
    hint: 'IANA time zone, only if they say they live in a different zone than the device’s',
  },
  keepPlan: {
    topic: null,
    kind: 'bool',
    hint: '"yes" when they are fine with the plan problems as they are',
  },
  startOver: {
    topic: null,
    kind: 'bool',
    hint: '"yes" only when they explicitly ask to start the setup over',
  },
} as const satisfies Record<string, FieldSpec>;

export type SetupField = keyof typeof SETUP_FIELDS;
export const SETUP_FIELD_KEYS = Object.keys(SETUP_FIELDS) as SetupField[];

const text = (max: number) => z.string().trim().min(1).max(max);
const minutes = (min: number, max: number) => z.number().int().min(min).max(max);

/** What the chat knows so far. Every field is optional: missing means "not asked yet". */
export const setupFactsSchema = z
  .object({
    templateKey: z.enum(TEMPLATE_KEYS),
    goalTitle: text(120),
    skillName: text(60),
    targetRole: text(80),
    targetCompanies: z.array(text(60)).max(20),
    stretchCompanies: z.array(text(60)).max(20),
    deadline: localDateSchema,
    hasFixedWork: z.boolean(),
    workLabel: text(30),
    workDays: weekdaysSchema.refine((d) => d.length > 0),
    workStart: localTimeSchema,
    workEnd: localTimeSchema,
    commuteMinutes: minutes(0, 240),
    currentBedtime: localTimeSchema,
    currentWake: localTimeSchema,
    targetBedtime: localTimeSchema,
    targetWake: localTimeSchema,
    weekdayStudyMinutes: minutes(0, 900),
    weekendStudyMinutes: minutes(0, 900),
    studyWindow: z.enum(['morning', 'evening']),
    morningRevisionMinutes: minutes(0, 120),
    skillLevel: z.enum(SKILL_LEVELS),
    skillNotes: text(500),
    tracksConfirmed: z.boolean(),
    dropTracks: z.array(refSchema).max(20),
    addTracks: z.array(text(60)).max(6),
    restDays: weekdaysSchema,
    exercise: z.boolean(),
    exerciseActivity: text(40),
    exerciseSessions: z.number().int().min(1).max(7),
    exerciseDays: weekdaysSchema.refine((d) => d.length > 0),
    exerciseTime: localTimeSchema,
    exerciseMinutes: minutes(10, 240),
    quietStart: localTimeSchema,
    quietEnd: localTimeSchema,
    timezone: timezoneSchema,
    /** Set by the model when the user is fine with the plan problems; the server records them. */
    keepPlan: z.boolean(),
    /** Plan problems the user accepted, so the chat doesn't bring them up again. */
    acceptedProblems: z.array(text(300)).max(10),
  })
  .partial();
export type SetupFacts = z.output<typeof setupFactsSchema>;
type FactKey = keyof SetupFacts;

/** Keep the valid fields of untrusted facts (e.g. sent back by the browser); drop the rest. */
export function sanitizeSetupFacts(raw: unknown): SetupFacts {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, unknown> = {};
  const shape = setupFactsSchema.shape;
  for (const key of Object.keys(shape) as FactKey[]) {
    const value = (raw as Record<string, unknown>)[key];
    if (value === undefined || value === null) continue;
    const parsed = shape[key].safeParse(value);
    if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
  }
  return out as SetupFacts;
}

// ── Parsing one value ────────────────────────────────────────────────────────────────────────
//
// Values come from the model (asked for "HH:MM", minutes, YYYY-MM-DD…) and, as a fallback, from
// the user's own short answers. Both drift from the requested format ("6 months", "3 times a
// week", "2 am", "Dec 2027"), and a value that doesn't parse is dropped, which makes the chat
// ask again. So the parsers accept the common ways people write these things.

const CLEAR_WORDS = new Set(['', 'none', 'null', 'unknown', 'clear', 'n/a', '-']);

/** Lower case, single spaces, no trailing punctuation. */
const tidy = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?,;:]+$/, '');

/** Leading words that only soften a value: "around 7", "about 2 hours", "by Dec 2027". */
const SOFTENERS =
  /^(?:(?:at|around|about|approx(?:imately)?\.?|roughly|maybe|probably|usually|normally|generally|like|by|till|until|ideally|max(?:imum)?|only|just|~|≈)\s*)+/;

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  eighteen: 18,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fortyfive: 45,
  sixty: 60,
  ninety: 90,
};

/** "two hours" → "2 hours", "forty-five min" → "45 min". */
const digits = (s: string) =>
  s
    .replace(/\bforty[- ]five\b/g, '45')
    // "a" and "an" only count before a unit: "an hour", not "45 min a day".
    .replace(/\ban? (?=(?:hours?|hrs?|years?|months?|weeks?|minutes?|mins?)\b)/g, '1 ')
    .replace(/\b[a-z]+\b/g, (w) =>
      w !== 'a' && w !== 'an' && w in NUMBER_WORDS ? String(NUMBER_WORDS[w]) : w,
    );

/**
 * "21:30", "9:30 pm", "9pm", "9", "0730", "7.30", "noon", "2 at night", "around 7 in the
 * morning", "11 o'clock" → "HH:mm". Without am/pm a bare hour is read as 24-hour time.
 */
export function parseClock(raw: string): LocalTime | null {
  let s = tidy(raw).replace(SOFTENERS, '');
  if (/^(?:12 ?)?(?:noon|midday)$/.test(s)) return '12:00';
  if (/^(?:12 ?)?midnight$/.test(s)) return '00:00';
  s = s.replace(/(\d)\s*([ap])\.?\s?m\b\.?/g, '$1 $2m');
  let period: 'am' | 'pm' | 'night' | null = null;
  const periods: [RegExp, 'am' | 'pm' | 'night'][] = [
    [/\b(?:am|in the morning|morning)\b/, 'am'],
    [/\b(?:pm|in the (?:afternoon|evening)|afternoon|evening)\b/, 'pm'],
    [/\b(?:at night|in the night|night|tonight)\b/, 'night'],
  ];
  for (const [re, p] of periods) {
    if (re.test(s)) {
      period = p;
      s = s.replace(re, ' ');
      break;
    }
  }
  s = s
    .replace(/\b(?:o'?clock|hrs?|hours|ish)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m = /^(\d{1,2})(?:\s?[:.h]\s?(\d{2})|\s?(\d{2}))?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? m[3] ?? 0);
  if (min > 59) return null;
  if (period === 'am' || period === 'pm') {
    if (h >= 13 && h <= 23 && period === 'pm') {
      // "14 pm": already 24-hour.
    } else if (h < 1 || h > 12) return null;
    else h = period === 'am' ? h % 12 : (h % 12) + 12;
  } else if (period === 'night') {
    // Late evening or the small hours: "11 at night" is 23:00, "2 at night" is 02:00.
    if (h === 12) h = 0;
    else if (h >= 6 && h <= 11) h += 12;
    else if (h > 23) return null;
  } else if (h === 24 && min === 0) h = 0;
  else if (h > 23) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

const DAY_WORDS: Record<string, Weekday> = {
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
  sun: 7,
  sunday: 7,
};

function dayToken(token: string): Weekday | null {
  if (/^[1-7]$/.test(token)) return Number(token) as Weekday;
  return DAY_WORDS[token.replace(/s$/, '')] ?? DAY_WORDS[token] ?? null;
}

/** Words around day names that carry no meaning here: "Sunday off", "only on Mon and Fri". */
const DAY_FILLERS = new Set([
  'and',
  'on',
  'only',
  'every',
  'each',
  'the',
  'day',
  'days',
  'off',
  'rest',
  'free',
  'a',
  'week',
  'per',
  'from',
  'plus',
  'also',
  'i',
  'work',
  'want',
]);

/** "Mon-Fri", "1,3,5", "weekends", "Sat and Sun", "Sunday off", "daily", "none" → ISO weekdays. */
export function parseDays(raw: string): Weekday[] | null {
  let s = tidy(raw).replace(/[().!]/g, ' ');
  if (
    /^(?:none|no|nope|nothing|never|zero|0|-|not any|no days?(?: off)?|no rest(?: days?)?)$/.test(s)
  ) {
    return [];
  }
  s = s
    .replace(/every ?day|daily|all days|all week|7 days/g, '1-7')
    .replace(/week ?days/g, '1-5')
    .replace(/week ?ends?/g, '6,7')
    .replace(/\s*[–—-]\s*|\s+(?:to|through|till|until|thru)\s+/g, '-');
  const parts = s.split(/[\s,;/&+]+/).filter((p) => p && !DAY_FILLERS.has(p));
  if (parts.length === 0) return null;
  const out = new Set<Weekday>();
  for (const part of parts) {
    const range = part.split('-');
    if (range.length === 2) {
      const from = dayToken(range[0]!);
      const to = dayToken(range[1]!);
      if (!from || !to) return null;
      for (let d = from; ; d = ((d % 7) + 1) as Weekday) {
        out.add(d);
        if (d === to) break;
      }
    } else if (range.length === 1) {
      const d = dayToken(part);
      if (!d) return null;
      out.add(d);
    } else return null;
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * "90", "90 min", "1.5h", "2 hours", "1h 30m", "1:30", "an hour", "half an hour", "2-3 hours"
 * (the lower end), "45 min each way", "2 hrs a day" → minutes.
 */
export function parseMinutes(raw: string): number | null {
  let s = tidy(raw)
    .replace(SOFTENERS, '')
    .replace(/^(?:an?|one) (?:hour|hr) and (?:a )?half\b/, '90 min')
    .replace(/^(?:one|1) and (?:a )?half (?:hours?|hrs?)\b/, '90 min')
    .replace(/^half (?:an? )?(?:hour|hr)\b/, '30 min')
    .replace(/^(?:a )?quarter (?:of an? )?hour\b/, '15 min')
    .replace(/^(?:an?|one) (?:hour|hr)\b/, '60 min');
  s = digits(s)
    // A range counts as its lower end: "2-3 hours" → "2 hours".
    .replace(/^(\d+(?:\.\d+)?)\s*(?:-|–|—|to|or)\s*\d+(?:\.\d+)?(?=\s*[a-z])/, '$1');
  let m =
    /^(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)(?![a-z])\s*(?:and\s*)?(?:(\d+)\s*(?:minutes?|mins?|m)?(?![a-z]))?/.exec(
      s,
    );
  if (m) return Math.round(Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0));
  m = /^(\d+)\s*(?:minutes?|mins?|m)(?![a-z])/.exec(s);
  if (m) return Number(m[1]);
  m = /^(\d+):(\d{2})$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  // A bare number, possibly followed by words that don't change it ("45 each way").
  m = /^(\d+(?:\.\d+)?)(?:\s+(?:each|one|per|a|every|daily|on|for|in)\b.*)?$/.exec(s);
  if (m) return Math.round(Number(m[1]));
  return null;
}

/** "3", "3x", "3 times a week", "three", "twice", "every day" → sessions a week. */
function parseCount(raw: string): number | null {
  const s = digits(tidy(raw));
  if (/\b(?:every ?day|daily|all days|7 days)\b/.test(s)) return 7;
  if (/\b(?:alternate days|every other day)\b/.test(s)) return 3;
  if (/\bweek ?days\b/.test(s)) return 5;
  if (/\bweek ?ends?\b/.test(s)) return 2;
  if (/\bonce\b/.test(s)) return 1;
  if (/\btwice\b/.test(s)) return 2;
  if (/\bthrice\b/.test(s)) return 3;
  const m = /^(\d+)\s*(?:x|×|times?|sessions?|days?|a week|per week|\/ ?week|\/ ?wk)?\b/.exec(s);
  return m ? Number(m[1]) : null;
}

/** "6", "6 months", "six months", "a year", "1.5 years", "8 weeks" → months (may be fractional). */
function parseMonthCount(raw: string): number | null {
  const s = digits(
    tidy(raw)
      .replace(/^(?:in|within|about|around|roughly|next|for)\s+/g, '')
      .replace(/^half (?:a )?year\b/, '6 months')
      .replace(/^(?:a|one|1) year and (?:a )?half\b/, '18 months'),
  );
  let m = /^(\d+(?:\.\d+)?)\s*(?:years?|yrs?|y)\b/.exec(s);
  if (m) return Number(m[1]) * 12;
  m = /^(\d+(?:\.\d+)?)\s*(?:months?|mos?|mths?|m)\b/.exec(s);
  if (m) return Number(m[1]);
  m = /^(\d+(?:\.\d+)?)\s*(?:weeks?|wks?|w)\b/.exec(s);
  if (m) return (Number(m[1]) * 7) / 30.4;
  m = /^(\d+(?:\.\d+)?)$/.exec(s);
  return m ? Number(m[1]) : null;
}

const MONTH_WORDS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const pad2 = (n: number) => String(n).padStart(2, '0');

function dateOf(y: number, m: number, d: number | 'last'): LocalDate | null {
  if (m < 1 || m > 12 || y < 2000 || y > 2100) return null;
  const day = d === 'last' ? new Date(Date.UTC(y, m, 0)).getUTCDate() : d;
  const value = `${y}-${pad2(m)}-${pad2(day)}`;
  return isLocalDate(value) ? value : null;
}

/**
 * "2027-12-15", "2027-12" and "Dec 2027" (the month's last day), "15 Dec 2027", "December 15,
 * 2027", "15/12/2027" (only when day and month can't be mixed up) → a date.
 */
export function parseDate(raw: string): LocalDate | null {
  const s = tidy(raw)
    .replace(/(\d)(?:st|nd|rd|th)\b/g, '$1')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:by|before|on|in|until|till|around|about)\s+/, '')
    .replace(/^(?:the\s+)?end of\s+/, '');
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return dateOf(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{4})-(\d{1,2})$/.exec(s);
  if (m) return dateOf(Number(m[1]), Number(m[2]), 'last');
  m = /^([a-z]+)\.? (\d{4})$/.exec(s);
  if (m && MONTH_WORDS[m[1]!]) return dateOf(Number(m[2]), MONTH_WORDS[m[1]!]!, 'last');
  m = /^(\d{1,2}) ([a-z]+)\.? (\d{4})$/.exec(s);
  if (m && MONTH_WORDS[m[2]!]) return dateOf(Number(m[3]), MONTH_WORDS[m[2]!]!, Number(m[1]));
  m = /^([a-z]+)\.? (\d{1,2}) (\d{4})$/.exec(s);
  if (m && MONTH_WORDS[m[1]!]) return dateOf(Number(m[3]), MONTH_WORDS[m[1]!]!, Number(m[2]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) return dateOf(Number(m[3]), b, a);
    if (b > 12 && a <= 12) return dateOf(Number(m[3]), a, b);
  }
  return null;
}

const YES = new Set([
  'yes',
  'y',
  'yeah',
  'yea',
  'ya',
  'yep',
  'yup',
  'sure',
  'ok',
  'okay',
  'true',
  'definitely',
  'absolutely',
  'correct',
  'right',
  'haan',
  'han',
  'ha',
  'ji',
]);
const NO = new Set(['no', 'n', 'nope', 'nah', 'false', 'never', 'nahi', 'nahin', 'na', 'not']);

/** "yes", "Yes, I do", "yep!", "no thanks", "nope", "of course" → true / false. */
export function parseBool(raw: string): boolean | null {
  const s = tidy(raw)
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .trim();
  if (/^(?:of course|i do|i have|i am|i'm|we do|it is|that'?s right)\b/.test(s)) return true;
  if (/^(?:i don'?t|i do not|i have no|i haven'?t|not really|no way)\b/.test(s)) return false;
  const first = s.split(' ')[0] ?? '';
  if (YES.has(first)) return true;
  if (NO.has(first)) return false;
  return null;
}

/** Plain one-line text: no control characters, single spaces. */
function tidyText(raw: string, max: number): string | null {
  const s = raw
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s ? s.slice(0, max).trim() : null;
}

function parseList(raw: string, max: number, maxItems: number): string[] | null {
  let parts = raw.split(/[;\n]/);
  if (parts.length === 1 && raw.includes(',')) parts = raw.split(',');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const item = tidyText(part, max);
    if (!item || seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    out.push(item);
  }
  return out.length > 0 ? out.slice(0, maxItems) : null;
}

const LEVEL_WORDS: Record<string, SkillLevel> = {
  beginner: 'beginner',
  basic: 'beginner',
  basics: 'beginner',
  new: 'beginner',
  novice: 'beginner',
  fresher: 'beginner',
  intermediate: 'intermediate',
  medium: 'intermediate',
  moderate: 'intermediate',
  decent: 'intermediate',
  advanced: 'advanced',
  expert: 'advanced',
  strong: 'advanced',
};

function parseLevel(raw: string): SkillLevel | null {
  for (const word of tidy(raw).split(/[^a-z]+/)) {
    if (LEVEL_WORDS[word]) return LEVEL_WORDS[word];
  }
  return null;
}

/** What people call the templates, besides their keys and titles. */
const TEMPLATE_ALIASES: Record<string, TemplateKey> = {
  sde: 'sde_interview',
  'sde interviews': 'sde_interview',
  'sde interview': 'sde_interview',
  'coding interviews': 'sde_interview',
  'software engineer interviews': 'sde_interview',
  'frontend interviews': 'frontend_interview',
  frontend: 'frontend_interview',
  'backend interviews': 'backend_interview',
  backend: 'backend_interview',
  gate: 'gate',
  'gate cse': 'gate',
  'gate exam': 'gate',
  'learn a new skill': 'new_skill',
  'learn a skill': 'new_skill',
  'new skill': 'new_skill',
  'switch careers': 'career_transition',
  'switch career': 'career_transition',
  'career switch': 'career_transition',
  'change careers': 'career_transition',
  'career change': 'career_transition',
  'competitive programming': 'competitive_programming',
  cp: 'competitive_programming',
  'start from scratch': 'blank',
};

export function parseTemplate(raw: string): TemplateKey | null {
  const s = tidy(raw);
  const key = s.replace(/[\s-]+/g, '_');
  if ((TEMPLATE_KEYS as readonly string[]).includes(key)) return key as TemplateKey;
  return TEMPLATES.find((t) => t.title.toLowerCase() === s)?.key ?? TEMPLATE_ALIASES[s] ?? null;
}

/** Subject refs (or titles) of the template; unknown ones are left out, none known is an error. */
function parseTrackRefs(raw: string, templateKey: TemplateKey | undefined): string[] | null {
  if (!templateKey) return null;
  const tracks = getTemplate(templateKey).tracks;
  const out: string[] = [];
  let unknown = 0;
  for (const part of raw.split(/[;,\n]/)) {
    const s = part.trim().toLowerCase();
    if (!s) continue;
    const t = tracks.find((x) => x.ref === s || x.title.toLowerCase() === s);
    if (!t) unknown += 1;
    else if (!out.includes(t.ref)) out.push(t.ref);
  }
  return out.length > 0 || unknown === 0 ? out : null;
}

/** A study time of "2" means two hours: nobody plans two minutes a day. */
const SMALL_MEANS_HOURS = 10;

export type ParsedValue =
  { ok: true; value: unknown } | { ok: true; clear: true } | { ok: false; reason: string };

/** Parse a model-reported value for one field. `today` bounds dates; tracks need the template. */
export function parseSetupValue(
  field: SetupField,
  raw: string,
  ctx: { today: LocalDate; templateKey?: TemplateKey },
): ParsedValue {
  const spec: FieldSpec = SETUP_FIELDS[field];
  const value = String(raw ?? '').trim();
  const lower = value.toLowerCase();
  const isClear = CLEAR_WORDS.has(lower);
  const bad = (reason: string): ParsedValue => ({ ok: false, reason });
  const inRange = (n: number) =>
    (spec.min === undefined || n >= spec.min) && (spec.max === undefined || n <= spec.max);

  switch (spec.kind) {
    case 'bool': {
      const b = parseBool(value);
      return b === null ? bad('expected yes or no') : { ok: true, value: b };
    }
    case 'days': {
      if (isClear && !spec.allowEmpty) return { ok: true, clear: true };
      const days = parseDays(value);
      if (days === null) return bad('expected days like "Mon-Fri" or "Sat, Sun"');
      if (days.length === 0 && !spec.allowEmpty) return { ok: true, clear: true };
      return { ok: true, value: days };
    }
    case 'time': {
      if (isClear) return { ok: true, clear: true };
      const t = parseClock(value);
      return t ? { ok: true, value: t } : bad('expected a 24-hour time like "21:30"');
    }
    case 'minutes': {
      // Where 0 is a real answer ("no commute", "nothing on weekends"), "none" means 0.
      if (
        spec.min === 0 &&
        /^(?:none|no|nothing|zero|nil|no commute|wfh|work from home|from home|remote)$/.test(lower)
      ) {
        return { ok: true, value: 0 };
      }
      if (isClear) return { ok: true, clear: true };
      let n = parseMinutes(value);
      if (n !== null && spec.smallMeansHours && /^\d+(?:\.\d+)?$/.test(value)) {
        const bare = Number(value);
        if (bare > 0 && bare <= SMALL_MEANS_HOURS) n = Math.round(bare * 60);
      }
      if (n === null) return bad('expected a duration like "90" or "1h 30m"');
      return inRange(n) ? { ok: true, value: n } : bad(`expected ${spec.min}–${spec.max}`);
    }
    case 'count': {
      if (isClear) return { ok: true, clear: true };
      const n = parseCount(value);
      if (n === null) return bad('expected a whole number');
      return inRange(n) ? { ok: true, value: n } : bad(`expected ${spec.min}–${spec.max}`);
    }
    case 'months': {
      const n = parseMonthCount(value);
      if (n === null || !inRange(n)) return bad(`expected ${spec.min}–${spec.max} months`);
      return { ok: true, value: addDays(ctx.today, Math.round(n * 30.4)) };
    }
    case 'date': {
      if (isClear) return { ok: true, clear: true };
      const date = parseDate(value);
      if (!date) return bad('expected a date like 2027-06-30');
      if (date <= ctx.today) return bad('the date must be after today');
      if (date > addDays(ctx.today, 5 * 366)) return bad('the date is too far away');
      return { ok: true, value: date };
    }
    case 'text': {
      if (isClear) return { ok: true, clear: true };
      const t = tidyText(value, spec.max ?? 120);
      return t ? { ok: true, value: t } : bad('empty');
    }
    case 'list': {
      if (isClear) return { ok: true, clear: true };
      const list = parseList(value, spec.max ?? 60, spec.maxItems ?? 20);
      return list ? { ok: true, value: list } : bad('empty list');
    }
    case 'template': {
      const key = parseTemplate(value);
      return key ? { ok: true, value: key } : bad('unknown template key');
    }
    case 'window': {
      if (isClear) return { ok: true, clear: true };
      if (/\b(?:mornings?|early|am|before work|dawn)\b/.test(lower)) {
        return { ok: true, value: 'morning' };
      }
      if (/\b(?:evenings?|nights?|pm|after work|late|after office)\b/.test(lower)) {
        return { ok: true, value: 'evening' };
      }
      return bad('expected "morning" or "evening"');
    }
    case 'level': {
      const level = parseLevel(value);
      return level
        ? { ok: true, value: level }
        : bad('expected beginner, intermediate or advanced');
    }
    case 'tracks': {
      if (isClear) return { ok: true, value: [] };
      const refs = parseTrackRefs(value, ctx.templateKey);
      return refs ? { ok: true, value: refs } : bad('unknown subject for this template');
    }
    case 'zone':
      return isValidZone(value) ? { ok: true, value } : bad('unknown time zone');
  }
}
