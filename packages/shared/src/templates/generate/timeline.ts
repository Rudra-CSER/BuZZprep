import type { Weekday } from '../../constants';
import type { Recurrence } from '../../time';
import { lm } from './context';
import type { RoutineBuilder } from './routine-builder';

/** A stretch of one day in logical minutes (04:00 = 0), end exclusive. */
export interface Span {
  start: number;
  end: number;
}

/** Extra room kept free around exercise: changing, travel, a shower. */
export const EXERCISE_BUFFER_MINUTES = 15;

export const floor5 = (n: number) => Math.floor(n / 5) * 5;

function occursOnWeekday(r: Recurrence, day: Weekday): boolean {
  if (r.freq === 'daily') return true;
  if (r.freq === 'weekly') return r.byWeekday.includes(day);
  return false;
}

/**
 * The waking part of each weekday and what is already planned in it, read from the activities
 * placed so far. Later steps use it to put things only where they fit.
 */
export class Timeline {
  constructor(
    private readonly b: RoutineBuilder,
    /** When the day starts (waking up). */
    readonly dayStart: number,
    /** When the day ends (wind-down). */
    readonly dayEnd: number,
  ) {}

  /** Blocking activities on that day (sleep excluded: it bounds the day instead). */
  busy(day: Weekday): (Span & { title: string })[] {
    const out: (Span & { title: string })[] = [];
    for (const a of this.b.activities) {
      if (a.blocking === false || a.category === 'sleep') continue;
      if (!occursOnWeekday(a.recurrence, day)) continue;
      const pad = a.category === 'gym' ? EXERCISE_BUFFER_MINUTES : 0;
      const start = lm(a.startTime);
      out.push({ start: start - pad, end: start + a.durationMinutes + pad, title: a.title });
    }
    return out.sort((x, y) => x.start - y.start);
  }

  /** Free stretches between `from` and `to`, inside the waking day. */
  gaps(day: Weekday, from: number, to: number): Span[] {
    const lo = Math.max(from, this.dayStart);
    const hi = Math.min(to, this.dayEnd);
    const out: Span[] = [];
    let cursor = lo;
    for (const s of this.busy(day)) {
      if (s.end <= cursor) continue;
      if (s.start >= hi) break;
      if (s.start > cursor) out.push({ start: cursor, end: s.start });
      cursor = Math.max(cursor, s.end);
    }
    if (cursor < hi) out.push({ start: cursor, end: hi });
    return out.filter((g) => g.end - g.start >= 5);
  }

  /** Whether `minutes` starting at `start` stays inside the waking day and clear of others. */
  fits(day: Weekday, start: number, minutes: number): boolean {
    if (start < this.dayStart || start + minutes > this.dayEnd) return false;
    return this.busy(day).every((s) => s.end <= start || s.start >= start + minutes);
  }

  /** Titles of blocking activities that overlap the span. */
  clashes(day: Weekday, start: number, minutes: number): string[] {
    return this.busy(day)
      .filter((s) => s.start < start + minutes && s.end > start)
      .map((s) => s.title);
  }

  /**
   * Where `minutes` can go on a day: at `preferred` if free, else the earliest free start after
   * it, else the earliest fit before it (all within [from, to]). Null when nothing fits.
   */
  place(day: Weekday, minutes: number, preferred: number, from: number, to: number): number | null {
    const gaps = this.gaps(day, from, to);
    for (const g of gaps) {
      const start = Math.max(g.start, preferred);
      if (start + minutes <= g.end) return start;
    }
    for (const g of gaps) if (g.end - g.start >= minutes) return g.start;
    return null;
  }

  /** The longest free stretch in [from, to], if any. */
  largestGap(day: Weekday, from: number, to: number): Span | null {
    let best: Span | null = null;
    for (const g of this.gaps(day, from, to)) {
      if (!best || g.end - g.start > best.end - best.start) best = g;
    }
    return best;
  }
}
