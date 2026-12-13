import { describe, expect, it } from 'vitest';
import { pomodoroAt, pomodoroPhases } from '../src/schedule';

const shape = (total: number) =>
  pomodoroPhases(total).map((p) => `${p.kind[0]}${p.endMinute - p.startMinute}`);

describe('pomodoroPhases', () => {
  it('keeps a short session as one round', () => {
    expect(shape(20)).toEqual(['f20']);
    expect(shape(30)).toEqual(['f30']);
  });

  it('splits longer sessions into 25-minute rounds with 5-minute breaks', () => {
    expect(shape(45)).toEqual(['f25', 'b5', 'f15']);
    expect(shape(90)).toEqual(['f25', 'b5', 'f25', 'b5', 'f30']);
  });

  it('never ends on a break or a stub of a round', () => {
    for (let total = 1; total <= 240; total += 1) {
      const phases = pomodoroPhases(total);
      const last = phases[phases.length - 1]!;
      expect(last.kind).toBe('focus');
      expect(last.endMinute).toBe(total);
      for (const p of phases.slice(1).filter((x) => x.kind === 'focus')) {
        expect(p.endMinute - p.startMinute).toBeGreaterThanOrEqual(10);
      }
    }
  });

  it('takes a long break after the fourth round', () => {
    expect(shape(150)).toEqual(['f25', 'b5', 'f25', 'b5', 'f25', 'b5', 'f25', 'b15', 'f20']);
  });

  it('returns nothing for a session with no time', () => {
    expect(pomodoroPhases(0)).toEqual([]);
  });
});

describe('pomodoroAt', () => {
  const min = 60_000;
  const phases = pomodoroPhases(60); // 25 focus, 5 break, 30 focus

  it('finds the phase in progress and how far through it is', () => {
    const at = pomodoroAt(phases, 10 * min);
    expect(at.phase?.kind).toBe('focus');
    expect(at.phaseProgress).toBeCloseTo(0.4);
    expect(at.phaseRemainingMs).toBe(15 * min);
    expect(at.completedRounds).toBe(0);
    expect(at.rounds).toBe(2);

    const onBreak = pomodoroAt(phases, 27 * min);
    expect(onBreak.phase?.kind).toBe('break');
    expect(onBreak.completedRounds).toBe(1);
    expect(onBreak.sessionProgress).toBeCloseTo(0.45);
  });

  it('reports overtime past the end, and treats negative time as the start', () => {
    const over = pomodoroAt(phases, 64 * min);
    expect(over.overtimeMs).toBe(4 * min);
    expect(over.phaseProgress).toBe(1);
    expect(over.completedRounds).toBe(2);
    expect(pomodoroAt(phases, -5000).phaseRemainingMs).toBe(25 * min);
  });
});
