import {
  CATEGORY_META,
  POMODORO_STYLE_LABELS,
  pomodoroAt,
  pomodoroPhases,
  resolvePomodoro,
  type PomodoroPosition,
} from '@buzzprep/shared';
import { Pause, Play, Plus, SkipForward, Volume2, VolumeX, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { StatusBarBackdrop } from '@/components/StatusBarBackdrop';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useNow } from '@/lib/clock';
import { requestWakeLock } from '@/lib/pwa';
import { catVar, cn } from '@/lib/utils';
import { useOccurrence, useUpdateOccurrence } from './api';
import { playChime, unlockChime } from './chime';

interface TimerState {
  startedAt: number;
  pausedMs: number;
  pausedAt: number | null;
  /** Time added on top of the plan with "+5 min", in minutes (may be fractional). */
  extraMinutes: number;
  /** Break time skipped with "Skip break": moves the rounds on without counting as time spent. */
  skippedMs: number;
}

/** Added to the session each time "+5 min" is pressed. */
const EXTEND_MINUTES = 5;
const SOUND_KEY = 'bp-focus-sound';

function load(key: string): TimerState {
  const fresh: TimerState = {
    startedAt: Date.now(),
    pausedMs: 0,
    pausedAt: null,
    extraMinutes: 0,
    skippedMs: 0,
  };
  try {
    const raw = localStorage.getItem(key);
    // Timers saved before Pomodoro rounds have no extra or skipped time.
    if (raw) return { ...fresh, ...(JSON.parse(raw) as Partial<TimerState>) };
  } catch {
    /* ignore */
  }
  return fresh;
}

function clock(ms: number) {
  const total = Math.max(0, Math.round(Math.abs(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const minutes = (value: number) => `${Math.round(value)} min`;

/**
 * "Start today's session": a distraction-free Pomodoro timer. The planned time is split into
 * focus rounds and breaks in the style chosen for the day (25/5, 50/10 or the user's own); the
 * dial fills as each round passes, a bell starts each round and a quack each break, "+5 min"
 * adds time, and finishing records the real minutes spent. When the day starts with revision,
 * the first minutes say what to revise.
 */
export function FocusPage() {
  const { activityId, date } = useParams();
  const navigate = useNavigate();
  const { data } = useOccurrence(activityId, date);
  const update = useUpdateOccurrence();
  const key = `bp-focus:${activityId}:${date}`;
  const [timer, setTimer] = useState<TimerState>(() => load(key));
  const [sound, setSound] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const now = useNow(1000);

  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(timer));
  }, [key, timer]);

  useEffect(() => {
    let lock: Awaited<ReturnType<typeof requestWakeLock>> = null;
    const acquire = async () => {
      if (document.visibilityState === 'visible') lock = await requestWakeLock();
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, []);

  const plannedMinutes = data?.occurrence.durationMinutes ?? 0;
  const totalMinutes = plannedMinutes + timer.extraMinutes;
  const studyPlan = data?.occurrence.studyPlan ?? null;
  const pomodoro = studyPlan?.pomodoro ?? null;
  const settings = useMemo(() => resolvePomodoro(pomodoro), [pomodoro]);
  const phases = useMemo(() => pomodoroPhases(totalMinutes, settings), [totalMinutes, settings]);
  // The shared clock can trail the moment the timer started by a tick: never count below zero,
  // or the dial jumps above the planned time for a second after pressing Start.
  const elapsed = Math.max(
    0,
    now - timer.startedAt - timer.pausedMs - (timer.pausedAt ? now - timer.pausedAt : 0),
  );
  const at = pomodoroAt(phases, elapsed + timer.skippedMs);
  const over = at.overtimeMs > 0;
  const onBreak = !over && at.phase?.kind === 'break';

  // A bell when a round starts, a quack when a break starts, a chime at the end (not on first
  // render, and not after reopening the screen).
  const stage = !data ? 'loading' : over ? 'over' : `${at.index}`;
  const lastStage = useRef(stage);
  useEffect(() => {
    const previous = lastStage.current;
    lastStage.current = stage;
    if (previous === stage || previous === 'loading' || !sound || timer.pausedAt) return;
    playChime(over ? 'end' : onBreak ? 'break' : 'focus');
  }, [stage, sound, timer.pausedAt, over, onBreak]);

  if (!data) {
    return (
      <div className="fixed inset-x-0 top-0 z-50 h-[var(--app-height)] bg-background px-6 pt-[max(var(--safe-top),2.5rem)]">
        <Skeleton className="mx-auto h-80 w-full max-w-md rounded-[20px]" />
      </div>
    );
  }

  const o = data.occurrence;
  const revisionMinutes = studyPlan?.revisionMinutes ?? 0;
  const revising = !over && !onBreak && revisionMinutes > 0 && elapsed < revisionMinutes * 60_000;
  const styleLabel = POMODORO_STYLE_LABELS[pomodoro?.style ?? 'classic'];

  // The first tap allows sound; ring the bell then if the session has only just started.
  const onFirstTap = () => {
    if (unlockChime() && sound && !timer.pausedAt && elapsed < 15_000 && !onBreak) {
      playChime('focus');
    }
  };

  const togglePause = () =>
    setTimer((t) =>
      t.pausedAt
        ? { ...t, pausedMs: t.pausedMs + (Date.now() - t.pausedAt), pausedAt: null }
        : { ...t, pausedAt: Date.now() },
    );

  // Past the end, the added time counts from now rather than from the old end.
  const extend = () =>
    setTimer((t) => ({
      ...t,
      extraMinutes: t.extraMinutes + at.overtimeMs / 60_000 + EXTEND_MINUTES,
    }));

  const skipBreak = () => setTimer((t) => ({ ...t, skippedMs: t.skippedMs + at.phaseRemainingMs }));

  const toggleSound = () =>
    setSound((on) => {
      localStorage.setItem(SOUND_KEY, on ? 'off' : 'on');
      return !on;
    });

  const finish = () => {
    const spent = Math.max(1, Math.round(elapsed / 60_000));
    update.mutate({
      activityId: o.activityId,
      date: o.date,
      body: { status: 'completed', actualMinutes: spent },
    });
    localStorage.removeItem(key);
    toast.success(`${o.title} done — ${spent} min logged`);
    navigate('/', { replace: true });
  };

  const leave = () => {
    localStorage.removeItem(key);
    navigate(-1);
  };

  const status = timer.pausedAt
    ? 'Paused'
    : over
      ? 'Time’s up'
      : onBreak
        ? 'Break: stand up and stretch'
        : at.rounds > 1
          ? `Focus · round ${at.phase?.round ?? 1} of ${at.rounds}`
          : 'Focus';

  return (
    <div
      // Sized by the screen's own height (dvh) and scrollable as a last resort, so the controls
      // stay reachable however the phone is turned.
      className="fixed inset-x-0 top-0 z-50 flex h-[var(--app-height)] flex-col overflow-y-auto overscroll-contain bg-background pt-[max(var(--safe-top),0.75rem)] safe-x"
      style={catVar(o.category)}
      onPointerDown={onFirstTap}
    >
      <StatusBarBackdrop />
      <div className="flex shrink-0 items-center justify-between px-4 pt-1 short:pt-0">
        <Button variant="ghost" size="icon" onClick={leave} aria-label="Leave focus session">
          <X />
        </Button>
        <span className="text-[13px] font-medium cat-text">{CATEGORY_META[o.category].label}</span>
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleSound}
          aria-label="Sounds for rounds and breaks"
          aria-pressed={sound}
        >
          {sound ? <Volume2 /> : <VolumeX className="text-muted-foreground" />}
        </Button>
      </div>

      {/*
        Phone upright: title, dial and controls in one column. Phone sideways (short screens):
        the dial on the left, title and controls on the right, so nothing falls off the bottom.
      */}
      <div className="grid flex-1 content-center items-center justify-items-center gap-x-10 gap-y-6 px-6 pb-[max(var(--safe-bottom),1.25rem)] pt-2 [grid-template-areas:'title'_'dial'_'controls'] short:grid-cols-[auto_minmax(0,22rem)] short:justify-center short:gap-y-4 short:pt-0 short:[grid-template-areas:'dial_title'_'dial_controls']">
        <div className="grid justify-items-center gap-1.5 text-center [grid-area:title] short:self-end short:justify-items-start short:text-left">
          <h1 className="max-w-sm text-[22px] font-semibold leading-snug tracking-[-0.01em] short:text-[20px]">
            {o.title}
          </h1>
          <p
            className={cn(
              'text-[14px] font-medium',
              over ? 'text-warning' : onBreak ? 'text-success' : 'text-muted-foreground',
            )}
          >
            {status}
          </p>
          {revising ? (
            <p className="max-w-sm rounded-[12px] bg-primary/10 px-3 py-1.5 text-[13px] text-primary">
              First {revisionMinutes} min: revise yesterday’s{' '}
              {studyPlan?.reviseSubjects.length ? studyPlan.reviseSubjects.join(', ') : 'study'}
            </p>
          ) : null}
        </div>

        <Dial at={at} over={over} paused={!!timer.pausedAt}>
          <span className="text-[21cqw] font-semibold leading-none tracking-[-0.03em] narrow tabular">
            {over ? `+${clock(at.overtimeMs)}` : clock(at.phaseRemainingMs)}
          </span>
          <span className="text-[6cqw] text-muted-foreground">
            {over
              ? `over your ${minutes(totalMinutes)}`
              : timer.extraMinutes > 0
                ? `${minutes(plannedMinutes)} + ${minutes(timer.extraMinutes)} added`
                : `of ${minutes(plannedMinutes)} · ${styleLabel}`}
          </span>
        </Dial>

        <div className="grid w-full max-w-sm justify-items-center gap-4 [grid-area:controls] short:self-start">
          <Rounds at={at} />
          {onBreak ? (
            <Button variant="ghost" size="sm" onClick={skipBreak} className="-my-1">
              <SkipForward /> Skip break
            </Button>
          ) : null}
          <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-3">
            <Button
              size="lg"
              variant={over ? 'tinted' : 'secondary'}
              onClick={extend}
              aria-label={`Add ${EXTEND_MINUTES} minutes`}
            >
              <Plus /> {EXTEND_MINUTES} min
            </Button>
            <Button
              size="icon"
              onClick={togglePause}
              aria-label={timer.pausedAt ? 'Resume' : 'Pause'}
              className="size-16 rounded-full shadow-[0_6px_20px_-8px_var(--primary)] [&_svg]:size-7"
            >
              {timer.pausedAt ? (
                <Play className="fill-current" />
              ) : (
                <Pause className="fill-current" />
              )}
            </Button>
            <Button size="lg" variant="outline" onClick={finish} aria-label="Finish and mark done">
              Finish
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The Pomodoro dial: a ring that closes and a fill that rises inside it as the round passes, in
 * the activity's colour (green on a break, amber once the time is up).
 */
function Dial({
  at,
  over,
  paused,
  children,
}: {
  at: PomodoroPosition;
  over: boolean;
  paused: boolean;
  children: ReactNode;
}) {
  const r = 118;
  const inner = 108;
  const circumference = 2 * Math.PI * r;
  const progress = Math.min(1, Math.max(0, at.phaseProgress));
  const tone = over
    ? 'var(--warning)'
    : at.phase?.kind === 'break'
      ? 'var(--success)'
      : 'var(--cat)';
  // A new element per phase, so a new round starts empty instead of animating backwards.
  const phaseKey = over ? 'over' : String(at.index);

  return (
    <div
      className={cn(
        'relative grid aspect-square w-[min(72vw,40dvh,300px)] place-items-center [container-type:inline-size] [grid-area:dial] short:w-[min(62dvh,250px)]',
        paused && 'opacity-70',
      )}
    >
      <svg viewBox="0 0 264 264" className="absolute inset-0 size-full" aria-hidden>
        <defs>
          <clipPath id="focus-dial-inside">
            <circle cx="132" cy="132" r={inner} />
          </clipPath>
        </defs>
        <circle cx="132" cy="132" r={inner} className="fill-card" />
        <g clipPath="url(#focus-dial-inside)">
          <rect
            key={phaseKey}
            x={24}
            y={24}
            width={216}
            height={inner * 2}
            fill={tone}
            fillOpacity={0.18}
            style={{
              transform: `scaleY(${progress})`,
              transformBox: 'fill-box',
              transformOrigin: 'bottom',
            }}
            className="transition-transform duration-1000 ease-linear"
          />
        </g>
      </svg>
      <svg viewBox="0 0 264 264" className="absolute inset-0 size-full -rotate-90" aria-hidden>
        <circle cx="132" cy="132" r={r} fill="none" strokeWidth="8" className="stroke-muted" />
        <circle
          key={phaseKey}
          cx="132"
          cy="132"
          r={r}
          fill="none"
          strokeWidth="8"
          strokeLinecap="round"
          stroke={tone}
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - progress)}
          className="transition-[stroke-dashoffset] duration-1000 ease-linear"
        />
      </svg>
      <div className="relative grid justify-items-center gap-[2cqw]" aria-live="off">
        {children}
      </div>
    </div>
  );
}

/** One dot per focus round: filled when done, a ring around the one in progress. */
function Rounds({ at }: { at: PomodoroPosition }) {
  if (at.rounds < 2) return null;
  const current = at.overtimeMs > 0 ? null : (at.phase?.round ?? null);
  return (
    <div
      className="flex items-center gap-2"
      role="img"
      aria-label={`${at.completedRounds} of ${at.rounds} rounds done`}
    >
      {Array.from({ length: at.rounds }, (_, i) => {
        const round = i + 1;
        return (
          <span
            key={round}
            className={cn(
              'size-2.5 rounded-full transition-colors',
              round <= at.completedRounds
                ? 'cat-dot'
                : round === current
                  ? 'ring-2 ring-inset ring-[var(--cat)]'
                  : 'bg-muted-foreground/25',
            )}
          />
        );
      })}
    </div>
  );
}
