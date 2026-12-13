import type { LocalTime } from '../time';
import type { PomodoroChoice } from './pomodoro';
import { pomodoroSessionMinutes, resolvePomodoro } from './pomodoro';
import type { DayStudyPlan } from './study-plan';

/**
 * Read a typed study plan such as "2 hours, done by 11", "4 rounds of 25/5" or "90 min deep".
 * Handles the common ways people say it without calling the AI; returns null when it finds
 * nothing it understands, so the caller can ask the AI instead.
 */
export function parseStudyPlanText(input: string): DayStudyPlan | null {
  const text = input.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const plan: DayStudyPlan = {};

  // Pomodoro: "50/10", "25-5", "deep", "classic", "4 rounds of 30", "4 x 25".
  let pomodoro: PomodoroChoice | null = null;
  const ratio = /\b(\d{1,3})\s*[/-]\s*(\d{1,2})\b/.exec(text);
  const rounds = /\b(\d{1,2})\s*(?:x|×|rounds?|sessions?|pomodoros?)\s*(?:of\s*)?(\d{1,3})?\b/.exec(
    text,
  );
  if (ratio) {
    const focus = Number(ratio[1]);
    const rest = Number(ratio[2]);
    if (focus === 25 && rest === 5) pomodoro = { style: 'classic' };
    else if (focus === 50 && rest === 10) pomodoro = { style: 'deep' };
    else if (focus >= 5 && focus <= 120 && rest <= 30)
      pomodoro = { style: 'custom', focusMinutes: focus, breakMinutes: rest };
  } else if (/\bdeep\b|\b50 ?min(?:ute)?s? (?:rounds?|blocks?)\b/.test(text)) {
    pomodoro = { style: 'deep' };
  } else if (/\bclassic\b|\bpomodoro\b/.test(text)) {
    pomodoro = { style: 'classic' };
  }
  if (rounds?.[2] && !pomodoro) {
    const focus = Number(rounds[2]);
    pomodoro =
      focus === 25
        ? { style: 'classic' }
        : focus === 50
          ? { style: 'deep' }
          : { style: 'custom', focusMinutes: focus, breakMinutes: focus >= 45 ? 10 : 5 };
  }
  if (pomodoro) plan.pomodoro = pomodoro;

  // Length: "2 hours", "1.5h", "2 hr 30 min", "90 min", or a number of rounds.
  const hours =
    /\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b(?:\s*(?:and\s*)?(\d{1,2})\s*(?:minutes?|mins?|m)\b)?/.exec(
      text,
    );
  const minutes = /\b(\d{1,3})\s*(?:minutes?|mins?|m)\b/.exec(text);
  if (hours) {
    plan.targetMinutes = Math.round(Number(hours[1]) * 60 + Number(hours[2] ?? 0));
  } else if (rounds && Number(rounds[1]) > 0) {
    plan.targetMinutes = pomodoroSessionMinutes(Number(rounds[1]), resolvePomodoro(pomodoro));
  } else if (minutes && !ratio) {
    plan.targetMinutes = Number(minutes[1]);
  } else if (/\b(?:no study|skip|day off|off tomorrow)\b/.test(text)) {
    plan.targetMinutes = 0;
  }
  if (plan.targetMinutes != null) {
    plan.targetMinutes = Math.min(720, Math.max(0, Math.round(plan.targetMinutes / 5) * 5));
  }

  // Finish time: "by 11", "till 10:30 pm", "until 23:00", "before 9am".
  const finish =
    /\b(?:by|till|until|before|up ?to|done at)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/.exec(text);
  if (finish) plan.endBy = toLocalTime(Number(finish[1]), Number(finish[2] ?? 0), finish[3]);

  return Object.keys(plan).length > 0 ? plan : null;
}

/** "11" with no am/pm means the evening, since that's when people finish studying. */
function toLocalTime(hour: number, minute: number, meridiem?: string): LocalTime | null {
  if (hour > 23 || minute > 59) return null;
  let h = hour;
  if (meridiem === 'pm' && h < 12) h += 12;
  else if (meridiem === 'am' && h === 12) h = 0;
  else if (!meridiem && h >= 1 && h <= 11) h += 12;
  return `${String(h % 24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
