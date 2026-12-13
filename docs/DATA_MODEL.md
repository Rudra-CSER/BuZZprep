# Data model

MongoDB, accessed through Mongoose. Models live in `apps/server/src/db/models/`; validation of incoming data uses the zod schemas in `packages/shared/src/schemas/`.

**Conventions**

- Every document except `users` has a `userId`, and every query filters by the signed-in user's id. There is no cross-user data and no public view of anything.
- Local dates are strings `YYYY-MM-DD` and local times `HH:mm`, interpreted in the profile's time zone. Absolute moments (`createdAt`, `fireAt`, `completedAt`) are `Date`s in UTC.
- Most documents have `createdAt` / `updatedAt` timestamps (omitted below).
- Indexes are created explicitly at startup (`autoIndex` is off), so production never builds indexes implicitly.
- `USER_OWNED_MODELS` in `models/index.ts` lists every per-user collection. Account export and account deletion iterate over it, so a new collection only needs to be added there to be covered.

```mermaid
erDiagram
    users ||--|| userprofiles : has
    users ||--o{ sessions : "signed in on"
    users ||--o{ plans : pursues
    users ||--o{ scheduletemplates : keeps
    scheduletemplates ||--o{ activities : contains
    activities ||--o{ activityoccurrences : "exceptions for"
    users ||--o{ dayplans : "day modes"
    activities ||--o{ reminders : "reminded by"
    users ||--o{ reminders : "standalone rules"
    users ||--o{ pushsubscriptions : "devices"
    reminders ||--o{ notifications : "planned into"
    users ||--o{ learningtracks : studies
    learningtracks ||--o{ learningtopics : contains
    learningtopics ||--o{ dsaproblems : "practised by"
    users ||--o{ studysessions : logs
    users ||--o{ journalentries : writes
    users ||--o{ weeklyreviews : reviews
    users ||--o{ habits : tracks
    habits ||--o{ habitcompletions : "checked off"
    users ||--o{ careerapplications : applies
```

## Accounts

### `users`

| Field                              | Notes                                                      |
| ---------------------------------- | ---------------------------------------------------------- |
| `email`                            | Lower-cased, unique.                                       |
| `passwordHash`                     | argon2id. Never returned by the API.                       |
| `displayName`                      | Shown in greetings.                                        |
| `role`                             | `user` or `admin`. The first account on a server is admin. |
| `lastLoginAt`, `passwordChangedAt` |                                                            |

### `sessions`

| Field                     | Notes                                                               |
| ------------------------- | ------------------------------------------------------------------- |
| `userId`                  |                                                                     |
| `tokenHash`               | SHA-256 of the cookie token. The raw token is never stored. Unique. |
| `expiresAt`               | Rolling; a TTL index deletes expired sessions automatically.        |
| `lastSeenAt`, `userAgent` | For a future "signed-in devices" list.                              |

### `userprofiles` (one per user)

Person-level settings. Everything the setup wizard asks lives here or on the plan, never in code.

| Field                                        | Notes                                                                                                                                                                 |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timezone`                                   | IANA name, e.g. `Asia/Kolkata`.                                                                                                                                       |
| `dayBoundaryMinutes`                         | When a new day starts, in minutes after midnight. Default 240 (04:00).                                                                                                |
| `weekStartsOn`                               | 1 (Monday) or 7 (Sunday).                                                                                                                                             |
| `professional`, `education`                  | Optional free-form details (designation, organisation, degree, grade…).                                                                                               |
| `work`, `sleep`, `study`, `fitness`          | Working days and hours, commute, pressure; current and target sleep; study minutes; gym.                                                                              |
| `restDays`                                   | Weekdays treated as rest days for habits.                                                                                                                             |
| `skills`                                     | Self-assessed levels per area and notes.                                                                                                                              |
| `notifications`                              | Reminder preferences: master switch, quiet hours, kinds on/off, muted categories, snooze length, 12/24-hour time.                                                     |
| `revisionIntervals`                          | Spaced-revision intervals in days. Default `[1, 3, 7, 14, 30]`.                                                                                                       |
| `missedGraceMinutes`                         | How long after a session ends before it needs a decision. Default 30.                                                                                                 |
| `theme`                                      | `system`, `light` or `dark`.                                                                                                                                          |
| `modeRules`                                  | Optional per-user overrides of what busy / low-energy / recovery / vacation days do.                                                                                  |
| `pomodoro`                                   | The Pomodoro style last chosen in a study plan, used on days without their own. Null for 25/5.                                                                        |
| `onboardingAnswers`, `onboardingCompletedAt` | The setup wizard's answers, kept so "Reset to default schedule" can regenerate the plan.                                                                              |
| `journal`                                    | Journal settings: minutes before bed for the night journal, its reminder, AI on/off, keep recordings, automatic weekly summary (day and time). Null until first used. |

### `plans`

The preparation journey: goal, dates and milestones. One plan is `active` at a time.

| Field                                                       | Notes                                                    |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| `title`, `goalType`, `targetRole`, `description`            |                                                          |
| `targetCompanies`, `stretchCompanies`, `compensationTarget` |                                                          |
| `startDate`, `deadline`                                     | Local dates. Drive "Day 12 of 182" and milestone pacing. |
| `status`                                                    | `active`, `paused`, `completed`, `archived`.             |
| `milestones[]`                                              | `{ title, dueDate, completed, completedAt, note }`       |
| `sourceTemplate`                                            | Which template generated it, if any.                     |

### Connected apps (MCP)

Claude and other MCP apps that a user allowed (see [MCP.md](MCP.md)).

- `mcp_clients`: apps registered through OAuth dynamic registration (`clientId`, the registration).
- `mcp_auth_requests`: an "Allow this app?" request waiting on the consent page; TTL 15 minutes.
- `mcp_connections`: one per user and app (`userId`, `clientId`, `clientName`, `lastUsedAt`).
- `mcp_codes`: one-time authorization codes, SHA-256 hashed; TTL 10 minutes.
- `mcp_tokens`: access (1 hour) and refresh (60 days) tokens, SHA-256 hashed, removed with their connection.

Codes, tokens and connections are deleted with the account; codes and tokens are left out of the data export.

## Scheduling

### `scheduletemplates`

Named routines ("My routine", "Exam month"). `isActive` marks the one in use.

### `activities`

| Field                           | Notes                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `templateId`                    | The routine it belongs to.                                                                                                                                          |
| `title`, `description`, `notes` |                                                                                                                                                                     |
| `category`                      | `dsa`, `system_design`, `cs_fundamentals`, `job`, `gym`, `sleep`, `food`, `personal`, `journaling`, `rest`, `custom`.                                               |
| `startTime`, `durationMinutes`  | Local time and length. May cross midnight.                                                                                                                          |
| `recurrence`                    | `{ freq: 'once', date }`, or `{ freq: 'daily' \| 'weekly' \| 'monthly', interval, startDate, endDate?, byWeekday? (weekly), byMonthDay? (monthly, -1 = last day) }` |
| `priority`                      | `low`, `medium`, `high`, `critical`.                                                                                                                                |
| `essential`                     | Never changed by day modes.                                                                                                                                         |
| `blocking`                      | Occupies time for free-slot search. `false` for flexible personal time.                                                                                             |
| `trackId`                       | Optional link to a learning track.                                                                                                                                  |
| `modeBehavior`                  | Optional per-activity override of day-mode rules.                                                                                                                   |
| `progression`                   | Optional gradual shift: `{ fromTime, stepMinutes, everyDays, startDate, keepEnd }`.                                                                                 |
| `archived`                      | Deleting an activity archives it so past history stays readable.                                                                                                    |

### `activityoccurrences`

Exceptions only; sessions themselves are computed from activities. Unique on `{ userId, activityId, date }`, where `date` is the session's original logical date.

| Field                      | Notes                                                              |
| -------------------------- | ------------------------------------------------------------------ |
| `status`                   | `pending`, `completed`, `skipped`.                                 |
| `override`                 | `{ date, startTime, durationMinutes }` when the session was moved. |
| `completedAt`, `skippedAt` |                                                                    |
| `actualMinutes`, `note`    | What actually happened.                                            |

### `dayplans`

One per user and date: the day's mode and its own study plan, `{ date, mode: 'normal' | 'busy' | 'low_energy' | 'recovery' | 'vacation', note, study }`. `study` is null or `{ targetMinutes?, endBy?, pomodoro? }`, set from the home screen's study plan: total study minutes for the day, a time to finish by, and the Pomodoro style (`{ style: 'classic' | 'deep' | 'custom', focusMinutes?, breakMinutes? }`).

Nothing about catch-up is stored. Each time the agenda is read, the server walks the last 31 days (`planCatchUp` in `packages/shared/src/schedule/study-plan.ts`): study the routine planned but that wasn't done is added back 15 minutes a day (at most 30 minutes a day, forgiven after a week), skipping light days (low energy, recovery, vacation, or a journal energy of 2 or less). The study time of vacation days is spread evenly over the days after the vacation, up to the active plan's deadline, so the end date never moves. `applyStudyPlan` then stretches or trims today's and later study sessions to fit, without running into the next fixed activity, and labels each one with its Pomodoro style and the minutes of revision at its start.

## Reminders and notifications

### `reminders`

Rules. Either attached to an activity (`anchor: activity_start | activity_end`, `offsetMinutes`) or standalone (`anchor: time` with `time` and `recurrence`, or `anchor: milestone` with `daysBefore`).

| Field              | Notes                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `kind`             | `upcoming`, `start`, `overdue`, `missed_digest`, `daily_planning`, `journal`, `sleep`, `weekly_review`, `milestone`, `custom`. |
| `title`, `body`    | Optional custom text; otherwise generated.                                                                                     |
| `enabled`          |                                                                                                                                |
| `bypassQuietHours` | Used by default for the wake-up and bedtime-routine reminders, which follow your sleep schedule.                               |

### `pushsubscriptions`

One per device that turned reminders on. `endpoint` (unique) and `keys` come from the browser's Push API; `platform`, `deviceLabel` and `userAgent` identify the device in the UI; `lastSuccessAt`, `lastFailureAt` and `failureCount` track health. Removed automatically when the push service reports the subscription gone.

### `notifications` (the outbox)

Concrete reminders planned for the next 36 hours, plus snoozes and test pushes. See [NOTIFICATIONS.md](NOTIFICATIONS.md) for the lifecycle.

| Field                                               | Notes                                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `dedupeKey`                                         | `ruleId:occurrence@fireTime`. Unique per user: re-planning never duplicates.                                             |
| `source`                                            | `schedule`, `snooze` or `test`.                                                                                          |
| `reminderId`, `activityId`, `occurrenceDate`        | What it is about.                                                                                                        |
| `kind`, `title`, `body`, `url`, `tag`               | What the device shows and opens.                                                                                         |
| `fireAt`                                            | When to send.                                                                                                            |
| `condition`                                         | `occurrence_pending` or `missed_exists`, re-checked at send time.                                                        |
| `urgency`, `ttlSeconds`, `maxLatenessSeconds`       | Delivery hints and how late is too late.                                                                                 |
| `status`, `statusReason`                            | `pending`, `processing`, `sent`, `failed`, `cancelled`, `suppressed`, `skipped_condition`, `expired`, `no_subscription`. |
| `attempts`, `lockedUntil`                           | Atomic claiming and retry backoff.                                                                                       |
| `sentAt`, `deliveredAt`, `clickedAt`, `actionTaken` | Delivery receipts from the service worker.                                                                               |
| `results[]`                                         | Per-device outcome: status code or error.                                                                                |
| `purgeAt`                                           | TTL index: rows are deleted 30 days after their fire time.                                                               |

Indexes: `{ userId, dedupeKey }` unique, `{ status, fireAt }` for dispatch, `{ userId, fireAt }` for history, TTL on `purgeAt`.

## Learning

These collections are populated by the setup wizard today; their screens and endpoints are the next phase (see [ROADMAP.md](ROADMAP.md)).

### `learningtracks`

DSA, System Design, CS Fundamentals or custom: `{ title, kind, description, color, resources[], order, archived }`.

### `learningtopics`

| Field                                             | Notes                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| `trackId`, `title`, `type`                        | `type` is `concept` or `practice`.                                 |
| `status`                                          | `not_started`, `in_progress`, `completed`.                         |
| `resources[]`, `notes`, `practicalImplementation` |                                                                    |
| `confidence`                                      | 1–5.                                                               |
| `revision`                                        | `{ stage, dueDate }` for spaced revision.                          |
| `history[]`                                       | `{ at, confidence, minutes, note }` per study or revision session. |

### `dsaproblems`

| Field                                                            | Notes                                                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `title`, `platform`, `url`, `difficulty`, `tags`                 | `url` is unique per user when present.                                                                               |
| `topicId`, `trackId`                                             | Optional links.                                                                                                      |
| `attempts[]`                                                     | `{ at, date, outcome, minutes, isRevision, notes }`. `outcome` is `independent`, `hints`, `editorial` or `unsolved`. |
| `firstOutcome`, `bestOutcome`, `latestOutcome`                   | Derived from attempts. A problem first solved with help is never counted as "first solved independently".            |
| `approach`, `code`, `timeComplexity`, `spaceComplexity`, `notes` |                                                                                                                      |
| `revision`                                                       | `{ stage, dueDate }`.                                                                                                |

### `studysessions`

Time actually spent: `{ trackId, topicId, activityId, occurrenceDate, startedAt, endedAt, durationMinutes, focus, notes }`.

## Personal

### `journalentries`

Private to their author. Never included in anything shared. The night journal is the `evening` entry.

| Field                                                                         | Notes                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`, `date`                                                                | `morning`, `evening`, `weekly`, `freeform`. One morning/evening/weekly entry per day (unique partial index). `date` is the logical date.                                                                                                       |
| `title`, `body`                                                               | `body` holds the typed log.                                                                                                                                                                                                                    |
| `answers[]`                                                                   | `{ key, question, answer }` for guided prompts. The question text is stored so old entries stay readable if prompts change.                                                                                                                    |
| `mood`, `energy`, `tags`                                                      |                                                                                                                                                                                                                                                |
| `clips[]`                                                                     | Voice recordings: `{ fileId, mimeType, bytes, durationSeconds, status, transcript, error }`. `status`: `uploaded → transcribing → transcribed` or `failed`. `fileId` points to the audio in GridFS and becomes null when the audio is deleted. |
| `notes`                                                                       | Revision notes: `{ summary, topics[{ name, keyPoints[], confidence }], problems[{ name, outcome, note }], mistakes[], questions[], reviseNext[] }`.                                                                                            |
| `notesSource`                                                                 | `ai` (written from the log) or `manual` (written or edited by you; never overwritten by generated notes).                                                                                                                                      |
| `notesStatus`, `notesError`, `notesModel`, `notesUpdatedAt`, `notesInputHash` | Progress of generated notes, and a hash of the log they were written from, so an unchanged log is never sent twice.                                                                                                                            |
| `completedAt`                                                                 | When the night was finished. A finished night silences its reminder.                                                                                                                                                                           |

Search matches notes, logs, answers and transcripts case-insensitively, always within one user's entries.

### `weeklyreviews`

`{ weekStart, stats, journalEntryId, focusNextWeek[] }`, unique per user and week, plus the AI week summary: `summary { headline, wins[], topics[], weakSpots[], revisionPlan[{ topic, task, why }], nextWeek[] }`, `summaryStatus`, `summaryError`, `summaryModel`, `summaryGeneratedAt`. The revision sheet itself is compiled from the nights' notes on request and not stored.

### `aijobs`

Background AI work: `{ type: transcribe | notes | weekly_summary, status: queued | running | done | failed, entryId, clipId, weekStart, auto, force, attempts, runAfter, lockedUntil, error }`. Claimed atomically by the worker with a lease, retried with backoff on temporary provider errors, purged 14 days after creation (TTL index).

### GridFS bucket `journal_audio`

Voice recordings, with the owner and entry in each file's metadata. Deleted once transcribed unless you choose to keep recordings, and always with the entry or the account.

### `habits` and `habitcompletions`

Habits: `{ name, description, targetPerWeek, days[], linkedCategory, graceMissesPerWeek, color, order, archived }`. Completions: `{ habitId, date, value, source: manual | auto, note }`, unique per habit and date.

### `careerapplications`

| Field                                              | Notes                                                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `company`, `role`, `location`, `jobUrl`            |                                                                                                                                       |
| `stage`                                            | `interested`, `preparing`, `applied`, `referral_requested`, `assessment`, `technical_interview`, `hr_interview`, `rejected`, `offer`. |
| `tier`                                             | `dream`, `target` or `safe`.                                                                                                          |
| `targetSalary`, `applicationDeadline`, `appliedAt` |                                                                                                                                       |
| `referral`, `contacts[]`                           |                                                                                                                                       |
| `interviews[]`                                     | `{ round, type, scheduledAt, status, questions[], feedback, lessonsLearned, rating }`                                                 |
| `stageHistory[]`                                   | `{ stage, at }`.                                                                                                                      |

## Retention and deletion

- Sessions expire through a TTL index; notifications are purged 30 days after their fire time; AI jobs after 14 days.
- Voice recordings are deleted as soon as they are transcribed, unless you turned on **Keep recordings**.
- Everything else is kept until you delete it.
- **Export** (`GET /api/v1/account/export`) returns every per-user collection as JSON, without session tokens or device push keys.
- **Delete account** removes the user and every document in every collection listed in `USER_OWNED_MODELS`, plus their recordings in GridFS.

## Backups

Use `mongodump` / `mongorestore`; see [DEPLOYMENT.md](DEPLOYMENT.md#backups).
