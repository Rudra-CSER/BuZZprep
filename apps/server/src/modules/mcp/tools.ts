import {
  activityCreateSchema,
  activityUpdateSchema,
  agendaQuerySchema,
  dayModeSchema,
  dayStudyPlanSchema,
  localDateSchema,
  localTimeSchema,
  milestoneInputSchema,
  milestonePatchSchema,
  objectIdSchema,
  occurrenceUpdateSchema,
  postponeSchema,
  reminderInputSchema,
  reminderPatchSchema,
  rescheduleSchema,
} from '@buzzprep/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Types } from 'mongoose';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { AppError } from '../../lib/errors';
import { parseDate, parseId } from '../../lib/params';
import { getDashboard } from '../dashboard/dashboard.service';
import {
  addMilestone,
  deleteMilestone,
  getActivePlan,
  listPlans,
  updateMilestone,
} from '../plans/plans.service';
import { getProfile, todayFor } from '../profile/profile.service';
import {
  createReminder,
  deleteReminder,
  listReminders,
  updateReminder,
} from '../reminders/reminders.service';
import {
  archiveActivity,
  createActivity,
  getActivity,
  listActivities,
  updateActivity,
} from '../schedule/activities.service';
import { getAgendaView, loadAgenda } from '../schedule/agenda.service';
import { clearDayMode, loadDayModes, setDayMode } from '../schedule/day-modes.service';
import {
  clearOverride,
  getOccurrence,
  getOccurrenceDetail,
  listNeedingDecision,
  postponeOccurrence,
  rescheduleOccurrence,
  suggestFreeSlots,
  updateOccurrence,
} from '../schedule/occurrences.service';
import { activateSchedule, listSchedules } from '../schedule/schedules.service';
import { getDayStudyPlan, setDayStudyPlan } from '../schedule/study-plan.service';

const INSTRUCTIONS = `buZZprep is the user's personal interview-prep planner: a daily routine of activities \
(study blocks, meals, sleep, exercise...), single sessions of those activities on given days, day modes \
(normal, busy, low energy, recovery, vacation), a daily study plan, reminders and a prep plan with milestones.

- Dates are calendar dates (YYYY-MM-DD) and times are 24-hour (HH:mm), both in the user's own time zone. \
Call get_overview first to learn today's date and the time zone.
- A session is one activity on one day, named by the activity's id and the date it was originally planned for.
- Changing an activity changes every future day of the routine. To change one day only, use the session tools.
- buZZprep has no calendar of meetings: put meetings and their links on the user's calendar with a calendar tool, \
and use buZZprep for routine, study and prep.`;

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const REMOVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

const activityId = objectIdSchema.describe(
  'Id of the activity (from list_activities or get_agenda)',
);
const sessionDate = localDateSchema.describe('The date the session was originally planned for');

function result(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] };
}

function failure(err: unknown): CallToolResult {
  let message = 'Something went wrong in buZZprep.';
  if (err instanceof z.ZodError) {
    message = `Invalid input: ${z.prettifyError(err)}`;
  } else if (err instanceof AppError) {
    message = err.message;
  }
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/**
 * A fresh MCP server for one request, acting as one buZZprep user. Every tool goes through the
 * same services, checks and notification re-planning as the app's own API.
 */
export function createBuzzprepMcpServer(
  ctx: AppContext,
  userId: Types.ObjectId,
  options: { version: string; logError: (err: unknown) => void },
): McpServer {
  const { version, logError } = options;
  const server = new McpServer({ name: 'buzzprep', version }, { instructions: INSTRUCTIONS });

  /** Run a tool body, turning errors into tool errors the model can read and fix. */
  const run =
    <A>(fn: (args: A) => Promise<unknown>, { writes = false } = {}) =>
    async (args: A): Promise<CallToolResult> => {
      try {
        const value = await fn(args);
        if (writes) ctx.notifications.queueReconcile(userId);
        return result(value);
      } catch (err) {
        if (!(err instanceof AppError) && !(err instanceof z.ZodError)) {
          // Unexpected: keep the details out of the client and in the server log.
          logError(err);
        }
        return failure(err);
      }
    };

  // ---- Overview -------------------------------------------------------------------------------

  server.registerTool(
    'get_overview',
    {
      title: 'Today at a glance',
      description:
        "Today's date and time zone, today's sessions with their status, the day mode, the active plan's next milestone and progress. Call this first.",
      annotations: READ,
    },
    run(async () => {
      const profile = await getProfile(userId);
      return {
        today: todayFor(profile),
        timezone: profile.timezone,
        now: new Date().toISOString(),
        dashboard: await getDashboard(userId, ctx.notifications.pushEnabled),
      };
    }),
  );

  server.registerTool(
    'get_agenda',
    {
      title: 'Agenda for a date range',
      description:
        'Every session from one date to another (at most 62 days), with times, status, moves and day modes.',
      inputSchema: { from: localDateSchema, to: localDateSchema },
      annotations: READ,
    },
    run((args) => getAgendaView(userId, agendaQuerySchema.parse(args))),
  );

  server.registerTool(
    'sessions_needing_review',
    {
      title: 'Sessions to check in',
      description: 'Past sessions that are still not marked done or skipped.',
      annotations: READ,
    },
    run(() => listNeedingDecision(userId)),
  );

  // ---- Routine --------------------------------------------------------------------------------

  server.registerTool(
    'list_routines',
    {
      title: 'List routines',
      description: 'The saved routines (schedules). One of them is active and drives the agenda.',
      annotations: READ,
    },
    run(() => listSchedules(userId)),
  );

  server.registerTool(
    'switch_routine',
    {
      title: 'Switch routine',
      description: 'Make another saved routine the active one.',
      inputSchema: { routineId: objectIdSchema },
      annotations: WRITE,
    },
    run(
      async ({ routineId }) => {
        await activateSchedule(userId, parseId(routineId, 'Schedule'));
        return { ok: true };
      },
      { writes: true },
    ),
  );

  server.registerTool(
    'list_activities',
    {
      title: 'List routine activities',
      description:
        'The recurring activities of the active routine (or of the routine given), with their times, repeat rules and reminders.',
      inputSchema: { routineId: objectIdSchema.optional() },
      annotations: READ,
    },
    run(({ routineId }) =>
      listActivities(userId, routineId ? parseId(routineId, 'Schedule') : undefined),
    ),
  );

  server.registerTool(
    'get_activity',
    {
      title: 'Get an activity',
      description: 'One routine activity with all its settings.',
      inputSchema: { activityId },
      annotations: READ,
    },
    run(({ activityId: id }) => getActivity(userId, parseId(id, 'Activity'))),
  );

  server.registerTool(
    'add_activity',
    {
      title: 'Add a routine activity',
      description:
        'Add a recurring or one-off activity to the active routine. Use recurrence {freq:"once", date} for a single day, or daily/weekly/monthly rules with a startDate.',
      inputSchema: activityCreateSchema.shape,
      annotations: WRITE,
    },
    run((args) => createActivity(userId, activityCreateSchema.parse(args)), { writes: true }),
  );

  server.registerTool(
    'update_activity',
    {
      title: 'Change a routine activity',
      description:
        'Change an activity for every day it happens (title, time, length, repeat rule, reminders...). Only the fields given change. For one day only, use the session tools.',
      inputSchema: { activityId, changes: activityUpdateSchema },
      annotations: WRITE,
    },
    run(
      ({ activityId: id, changes }) =>
        updateActivity(userId, parseId(id, 'Activity'), activityUpdateSchema.parse(changes)),
      { writes: true },
    ),
  );

  server.registerTool(
    'remove_activity',
    {
      title: 'Remove a routine activity',
      description:
        'Remove an activity from the routine. Its past sessions stay in history. Confirm with the user first.',
      inputSchema: { activityId },
      annotations: REMOVE,
    },
    run(
      async ({ activityId: id }) => {
        await archiveActivity(userId, parseId(id, 'Activity'));
        return { ok: true };
      },
      { writes: true },
    ),
  );

  // ---- Single sessions ------------------------------------------------------------------------

  server.registerTool(
    'get_session',
    {
      title: 'Get a session',
      description: 'One session of an activity on one day, with its status, note and any move.',
      inputSchema: { activityId, date: sessionDate },
      annotations: READ,
    },
    run(({ activityId: id, date }) =>
      getOccurrenceDetail(userId, parseId(id, 'Activity'), parseDate(date)),
    ),
  );

  server.registerTool(
    'update_session',
    {
      title: 'Check in a session',
      description:
        'Mark one session completed, skipped or pending again, and optionally add a note or the minutes actually spent.',
      inputSchema: { activityId, date: sessionDate, ...occurrenceUpdateSchema.shape },
      annotations: WRITE,
    },
    run(
      async ({ activityId: id, date, ...changes }) => {
        const aId = parseId(id, 'Activity');
        const day = parseDate(date);
        await updateOccurrence(userId, aId, day, occurrenceUpdateSchema.parse(changes));
        return { occurrence: await getOccurrence(userId, aId, day) };
      },
      { writes: true },
    ),
  );

  server.registerTool(
    'move_session',
    {
      title: 'Move a session',
      description:
        'Move one session to another day and/or time, optionally with a new length. Other days are unchanged.',
      inputSchema: {
        activityId,
        date: sessionDate,
        newDate: localDateSchema,
        startTime: localTimeSchema,
        durationMinutes: rescheduleSchema.shape.durationMinutes,
      },
      annotations: WRITE,
    },
    run(
      ({ activityId: id, date, newDate, startTime, durationMinutes }) =>
        rescheduleOccurrence(
          userId,
          parseId(id, 'Activity'),
          parseDate(date),
          rescheduleSchema.parse({ date: newDate, startTime, durationMinutes }),
        ),
      { writes: true },
    ),
  );

  server.registerTool(
    'postpone_session',
    {
      title: 'Postpone a session',
      description: 'Push one session later by a number of minutes.',
      inputSchema: { activityId, date: sessionDate, minutes: postponeSchema.shape.minutes },
      annotations: WRITE,
    },
    run(
      ({ activityId: id, date, minutes }) =>
        postponeOccurrence(userId, parseId(id, 'Activity'), parseDate(date), minutes),
      { writes: true },
    ),
  );

  server.registerTool(
    'undo_session_move',
    {
      title: 'Undo a session move',
      description: 'Put a moved or postponed session back at its routine time.',
      inputSchema: { activityId, date: sessionDate },
      annotations: WRITE,
    },
    run(
      async ({ activityId: id, date }) => ({
        occurrence: await clearOverride(userId, parseId(id, 'Activity'), parseDate(date)),
      }),
      { writes: true },
    ),
  );

  server.registerTool(
    'find_free_slots',
    {
      title: 'Find free slots',
      description: 'Suggested free times to move one session to.',
      inputSchema: { activityId, date: sessionDate },
      annotations: READ,
    },
    run(async ({ activityId: id, date }) => ({
      suggestions: await suggestFreeSlots(userId, parseId(id, 'Activity'), parseDate(date)),
    })),
  );

  // ---- Day modes and vacation -----------------------------------------------------------------

  server.registerTool(
    'get_day_modes',
    {
      title: 'Day modes',
      description: 'Days set to busy, low energy, recovery or vacation between two dates.',
      inputSchema: { from: localDateSchema, to: localDateSchema },
      annotations: READ,
    },
    run(async (args) => {
      const { from, to } = agendaQuerySchema.parse(args);
      return { dayModes: await loadDayModes(userId, from, to) };
    }),
  );

  server.registerTool(
    'set_day_mode',
    {
      title: 'Set a day mode',
      description:
        'Set a day (or a range, with "until") to normal, busy, low_energy, recovery or vacation. Vacation pauses the study routine for those days.',
      inputSchema: { date: localDateSchema, ...dayModeSchema.shape },
      annotations: WRITE,
    },
    run(
      async ({ date, ...input }) => ({
        dayModes: await setDayMode(userId, parseDate(date), dayModeSchema.parse(input)),
      }),
      { writes: true },
    ),
  );

  server.registerTool(
    'clear_day_mode',
    {
      title: 'Clear a day mode',
      description: 'Put one day back to normal.',
      inputSchema: { date: localDateSchema },
      annotations: WRITE,
    },
    run(
      async ({ date }) => {
        await clearDayMode(userId, parseDate(date));
        return { ok: true };
      },
      { writes: true },
    ),
  );

  // ---- Study plan -----------------------------------------------------------------------------

  server.registerTool(
    'get_study_plan',
    {
      title: "A day's study plan",
      description: "A day's study target, end time and Pomodoro style, with the planned blocks.",
      inputSchema: { date: localDateSchema },
      annotations: READ,
    },
    run(({ date }) => getDayStudyPlan(userId, parseDate(date), loadAgenda)),
  );

  server.registerTool(
    'set_study_plan',
    {
      title: "Set a day's study plan",
      description:
        'Set how many minutes to study on a day, when to be done by, and the Pomodoro style. Fields left out are cleared.',
      inputSchema: { date: localDateSchema, ...dayStudyPlanSchema.shape },
      annotations: WRITE,
    },
    run(
      ({ date, ...input }) =>
        setDayStudyPlan(userId, parseDate(date), dayStudyPlanSchema.parse(input), loadAgenda),
      { writes: true },
    ),
  );

  // ---- Reminders ------------------------------------------------------------------------------

  server.registerTool(
    'list_reminders',
    {
      title: 'List reminders',
      description: 'Every reminder rule, with the activity it belongs to.',
      annotations: READ,
    },
    run(() => listReminders(userId)),
  );

  server.registerTool(
    'add_reminder',
    {
      title: 'Add a reminder',
      description:
        'Add a reminder. anchor "time" needs a time and a recurrence; "activity_start"/"activity_end" need an activityId and an offset in minutes.',
      inputSchema: reminderInputSchema.shape,
      annotations: WRITE,
    },
    run((args) => createReminder(userId, reminderInputSchema.parse(args)), { writes: true }),
  );

  server.registerTool(
    'update_reminder',
    {
      title: 'Change a reminder',
      description: 'Change a reminder. Only the fields given change.',
      inputSchema: { reminderId: objectIdSchema, changes: reminderPatchSchema },
      annotations: WRITE,
    },
    run(
      ({ reminderId, changes }) =>
        updateReminder(userId, parseId(reminderId, 'Reminder'), reminderPatchSchema.parse(changes)),
      { writes: true },
    ),
  );

  server.registerTool(
    'delete_reminder',
    {
      title: 'Delete a reminder',
      description: 'Delete a reminder rule. Confirm with the user first.',
      inputSchema: { reminderId: objectIdSchema },
      annotations: REMOVE,
    },
    run(
      async ({ reminderId }) => {
        await deleteReminder(userId, parseId(reminderId, 'Reminder'));
        return { ok: true };
      },
      { writes: true },
    ),
  );

  // ---- Prep plan and milestones ---------------------------------------------------------------

  server.registerTool(
    'get_plan',
    {
      title: 'Prep plan',
      description:
        'The active prep plan with its deadline and milestones, and the other saved plans.',
      annotations: READ,
    },
    run(async () => ({ active: await getActivePlan(userId), plans: await listPlans(userId) })),
  );

  server.registerTool(
    'add_milestone',
    {
      title: 'Add a milestone',
      description: 'Add a dated milestone to a plan.',
      inputSchema: { planId: objectIdSchema, ...milestoneInputSchema.shape },
      annotations: WRITE,
    },
    run(
      ({ planId, ...input }) =>
        addMilestone(userId, parseId(planId, 'Plan'), milestoneInputSchema.parse(input)),
      { writes: true },
    ),
  );

  server.registerTool(
    'update_milestone',
    {
      title: 'Change a milestone',
      description:
        'Rename, re-date, complete or annotate a milestone. Only the fields given change.',
      inputSchema: {
        planId: objectIdSchema,
        milestoneId: objectIdSchema,
        changes: milestonePatchSchema,
      },
      annotations: WRITE,
    },
    run(
      ({ planId, milestoneId, changes }) =>
        updateMilestone(
          userId,
          parseId(planId, 'Plan'),
          parseId(milestoneId, 'Milestone'),
          milestonePatchSchema.parse(changes),
        ),
      { writes: true },
    ),
  );

  server.registerTool(
    'remove_milestone',
    {
      title: 'Remove a milestone',
      description: 'Remove a milestone from a plan. Confirm with the user first.',
      inputSchema: { planId: objectIdSchema, milestoneId: objectIdSchema },
      annotations: REMOVE,
    },
    run(
      ({ planId, milestoneId }) =>
        deleteMilestone(userId, parseId(planId, 'Plan'), parseId(milestoneId, 'Milestone')),
      { writes: true },
    ),
  );

  return server;
}
