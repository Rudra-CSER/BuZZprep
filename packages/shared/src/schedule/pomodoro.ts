/**
 * Pomodoro rounds for a focus session: the session's planned time is split into focus rounds
 * (25 min by default) with short breaks between them and a longer break after every fourth.
 * Pure functions over minutes and milliseconds; the timer screen renders what they return.
 */

export interface PomodoroSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  /** A long break follows every this many focus rounds. */
  roundsBeforeLongBreak: number;
}

export const DEFAULT_POMODORO: PomodoroSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  roundsBeforeLongBreak: 4,
};

/**
 * A break is only worth taking when at least this much focus time follows it; a shorter
 * remainder is added to the round before instead, so a session never ends on a break or on a
 * few-minute stub of a round.
 */
export const MIN_FOCUS_AFTER_BREAK_MINUTES = 10;

export interface PomodoroPhase {
  kind: 'focus' | 'break';
  /** 1-based focus round; a break carries the round it follows. */
  round: number;
  /** Minutes from the start of the session. */
  startMinute: number;
  endMinute: number;
}

/** The focus rounds and breaks that fill `totalMinutes`, in order. */
export function pomodoroPhases(
  totalMinutes: number,
  settings: PomodoroSettings = DEFAULT_POMODORO,
): PomodoroPhase[] {
  // Minutes may be fractional: time added to a running session starts from the moment it's added.
  const total = Math.max(0, totalMinutes);
  const phases: PomodoroPhase[] = [];
  const focusLen = Math.max(1, settings.focusMinutes);
  let t = 0;
  let round = 1;
  while (t < total) {
    const left = total - t;
    const breakLen =
      round % Math.max(1, settings.roundsBeforeLongBreak) === 0
        ? settings.longBreakMinutes
        : settings.shortBreakMinutes;
    // Take the whole remainder as this round when a break plus a worthwhile round won't fit.
    const fitsAnother = left >= focusLen + breakLen + MIN_FOCUS_AFTER_BREAK_MINUTES;
    const len = fitsAnother && breakLen > 0 ? focusLen : left;
    phases.push({ kind: 'focus', round, startMinute: t, endMinute: t + len });
    t += len;
    if (t >= total) break;
    phases.push({ kind: 'break', round, startMinute: t, endMinute: t + breakLen });
    t += breakLen;
    round += 1;
  }
  return phases;
}

export interface PomodoroPosition {
  /** The phase in progress; the last phase once the session's time is used up. */
  phase: PomodoroPhase | null;
  index: number;
  /** 0–1 through the current phase (1 once overtime). */
  phaseProgress: number;
  phaseRemainingMs: number;
  /** 0–1 through the whole session. */
  sessionProgress: number;
  /** Time past the end of the session, 0 until then. */
  overtimeMs: number;
  /** Focus rounds in the session and how many of them are finished. */
  rounds: number;
  completedRounds: number;
}

const MINUTE = 60_000;

/** Where `elapsedMs` into the session falls among its phases. */
export function pomodoroAt(phases: PomodoroPhase[], elapsedMs: number): PomodoroPosition {
  const ms = Math.max(0, elapsedMs);
  const rounds = phases.filter((p) => p.kind === 'focus').length;
  const last = phases[phases.length - 1] ?? null;
  const totalMs = (last?.endMinute ?? 0) * MINUTE;
  if (!last || ms >= totalMs) {
    return {
      phase: last,
      index: phases.length - 1,
      phaseProgress: 1,
      phaseRemainingMs: 0,
      sessionProgress: 1,
      overtimeMs: ms - totalMs,
      rounds,
      completedRounds: rounds,
    };
  }
  const index = phases.findIndex((p) => ms < p.endMinute * MINUTE);
  const phase = phases[index]!;
  const start = phase.startMinute * MINUTE;
  const length = (phase.endMinute - phase.startMinute) * MINUTE;
  const completedRounds = phases.slice(0, index).filter((p) => p.kind === 'focus').length;
  return {
    phase,
    index,
    phaseProgress: length > 0 ? (ms - start) / length : 1,
    phaseRemainingMs: phase.endMinute * MINUTE - ms,
    sessionProgress: ms / totalMs,
    overtimeMs: 0,
    rounds,
    completedRounds,
  };
}

/** The ways a study session can be split: the two classic Pomodoro ratios or your own. */
export const POMODORO_STYLES = ['classic', 'deep', 'custom'] as const;
export type PomodoroStyle = (typeof POMODORO_STYLES)[number];

/** A session's Pomodoro style; `custom` carries its own round and break lengths. */
export interface PomodoroChoice {
  style: PomodoroStyle;
  focusMinutes?: number | null;
  breakMinutes?: number | null;
  /** Custom only: a long break (three short breaks long) follows every this many rounds. */
  roundsBeforeLongBreak?: number | null;
}

export const POMODORO_PRESETS: Record<Exclude<PomodoroStyle, 'custom'>, PomodoroSettings> = {
  /** 25 minutes on, 5 off, 15 after every fourth round. */
  classic: DEFAULT_POMODORO,
  /** 50 minutes on, 10 off, 20 after every third round. */
  deep: { focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 20, roundsBeforeLongBreak: 3 },
};

export const POMODORO_STYLE_LABELS: Record<PomodoroStyle, string> = {
  classic: 'Classic 25/5',
  deep: 'Deep 50/10',
  custom: 'Your own',
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The round and break lengths for a choice; anything missing falls back to Classic. */
export function resolvePomodoro(choice?: PomodoroChoice | null): PomodoroSettings {
  if (!choice || choice.style === 'classic') return POMODORO_PRESETS.classic;
  if (choice.style === 'deep') return POMODORO_PRESETS.deep;
  const focus = clamp(Math.round(choice.focusMinutes ?? 25), 5, 120);
  const rest = clamp(Math.round(choice.breakMinutes ?? 5), 0, 30);
  return {
    focusMinutes: focus,
    shortBreakMinutes: rest,
    longBreakMinutes: rest * 3,
    roundsBeforeLongBreak: clamp(Math.round(choice.roundsBeforeLongBreak ?? 4), 1, 12),
  };
}

/**
 * Minutes to plan for `rounds` focus rounds: each round with the break that follows it, so
 * four Classic rounds make the two hours people expect. The timer folds the last break into
 * the final round.
 */
export function pomodoroSessionMinutes(rounds: number, settings: PomodoroSettings): number {
  const n = Math.max(0, Math.floor(rounds));
  let total = 0;
  for (let round = 1; round <= n; round++) {
    const long =
      round < n &&
      settings.roundsBeforeLongBreak > 0 &&
      round % settings.roundsBeforeLongBreak === 0;
    total +=
      settings.focusMinutes + (long ? settings.longBreakMinutes : settings.shortBreakMinutes);
  }
  return total;
}
