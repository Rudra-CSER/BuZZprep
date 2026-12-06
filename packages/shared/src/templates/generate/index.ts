/**
 * The plan generator: setup answers in, a complete configuration bundle out.
 *
 *   createContext ─▶ buildRoutine (sleep → work → study → weekend → exercise) ─▶ addReminders
 *                 └▶ milestones, habits, notification preferences, career
 */
export {
  generateBundle,
  generatePlan,
  type GeneratedPlan,
  type GenerateOptions,
} from './generate-bundle';
export { describeIssue, formatDayList, type PlanIssue } from './issues';
export { pickSpread } from './context';
export { summarizeWeek, type WeekSummary } from './summary';
export { defaultAnswers } from './defaults';
