import { describe, expect, it } from 'vitest';
import { normalizeAiPlan } from '../src/modules/schedule/study-plan.service';

describe('reading a typed study plan with the AI', () => {
  it('keeps only numbers in range', () => {
    expect(
      normalizeAiPlan({
        understood: true,
        studyMinutes: 133,
        endBy: '23:00',
        focusMinutes: 40,
        breakMinutes: 8,
        rounds: null,
      }),
    ).toEqual({
      targetMinutes: 135,
      endBy: '23:00',
      pomodoro: { style: 'custom', focusMinutes: 40, breakMinutes: 8 },
      source: 'ai',
    });
  });

  it('maps the usual ratios to their styles and works out the time from rounds', () => {
    expect(
      normalizeAiPlan({
        understood: true,
        studyMinutes: null,
        endBy: 'late',
        focusMinutes: 25,
        breakMinutes: 5,
        rounds: 4,
      }),
    ).toEqual({ targetMinutes: 120, endBy: null, pomodoro: { style: 'classic' }, source: 'ai' });
  });

  it('refuses notes that are not a study plan', () => {
    expect(() => normalizeAiPlan({ understood: false })).toThrow();
    expect(() => normalizeAiPlan({ understood: true, studyMinutes: 'lots' })).toThrow();
  });
});
