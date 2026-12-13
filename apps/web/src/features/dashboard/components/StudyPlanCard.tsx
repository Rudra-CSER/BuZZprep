import {
  addDays,
  formatDuration,
  resolvePomodoro,
  type LocalDate,
  type PomodoroChoice,
  type PomodoroStyle,
} from '@buzzprep/shared';
import { ChevronRight, Timer } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Stepper } from '@/components/ui/stepper';
import {
  useDayStudyPlan,
  useParseStudyPlan,
  useSaveDayStudyPlan,
  type DayStudyPlanView,
} from '@/features/schedule/api';
import { cn } from '@/lib/utils';

type Day = 'today' | 'tomorrow';
type Extra = 'planned' | '30' | '60' | '120' | 'custom';

const EXTRAS: Array<{ value: Extra; label: string }> = [
  { value: 'planned', label: 'As planned' },
  { value: '30', label: '+30 min' },
  { value: '60', label: '+1 h' },
  { value: '120', label: '+2 h' },
  { value: 'custom', label: 'Custom' },
];

function summary(view: DayStudyPlanView): string {
  const s = resolvePomodoro(view.study?.pomodoro ?? view.defaultPomodoro);
  const parts = [
    view.studyMinutes > 0 ? `${formatDuration(view.studyMinutes)} study` : 'No study',
    `${s.focusMinutes}/${s.shortBreakMinutes}`,
  ];
  const extra = view.catchUpMinutes + view.vacationMinutes;
  if (extra > 0) parts.push(`+${extra} min catch-up`);
  return parts.join(' · ');
}

/**
 * Home: how much to study tomorrow (or today) and in which Pomodoro style, in one row that
 * opens a sheet. Catch-up and vacation time are worked out by the app and shown here.
 */
export function StudyPlanCard({ today }: { today: LocalDate }) {
  const [day, setDay] = useState<Day>('tomorrow');
  const [open, setOpen] = useState(false);
  const date = day === 'today' ? today : addDays(today, 1);
  const { data } = useDayStudyPlan(date);

  return (
    <section className="grid gap-2">
      <div className="flex items-end justify-between gap-3 px-1">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Study plan</h2>
        <Segmented
          ariaLabel="Day"
          value={day}
          onValueChange={setDay}
          options={[
            { value: 'today', label: 'Today' },
            { value: 'tomorrow', label: 'Tomorrow' },
          ]}
          itemClassName="h-7 px-2.5 text-[13px]"
        />
      </div>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!data}
        className="flex min-h-14 items-center gap-3 rounded-[14px] border bg-card px-4 py-3 text-left hover:bg-muted/60"
      >
        <Timer className="size-5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium">{data ? summary(data) : 'Loading…'}</span>
          <span className="block text-[13px] text-muted-foreground">
            {data && data.revisionMinutes > 0
              ? `Starts with ${data.revisionMinutes} min revising the day before`
              : 'Change hours or Pomodoro style'}
          </span>
        </span>
        <ChevronRight className="size-4 text-muted-foreground" />
      </button>
      {data ? (
        <StudyPlanSheet
          key={`${date}:${open}`}
          view={data}
          dayLabel={day}
          open={open}
          onOpenChange={setOpen}
        />
      ) : null}
    </section>
  );
}

function extraOf(view: DayStudyPlanView): { extra: Extra; custom: number } {
  const target = view.study?.targetMinutes;
  if (target == null) return { extra: 'planned', custom: view.routineMinutes };
  const added = target - view.routineMinutes;
  const preset = EXTRAS.find((e) => e.value === String(added));
  return preset ? { extra: preset.value, custom: target } : { extra: 'custom', custom: target };
}

function StudyPlanSheet({
  view,
  dayLabel,
  open,
  onOpenChange,
}: {
  view: DayStudyPlanView;
  dayLabel: Day;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const initial = extraOf(view);
  const initialPomodoro = view.study?.pomodoro ?? view.defaultPomodoro ?? { style: 'classic' };
  const [extra, setExtra] = useState<Extra>(initial.extra);
  const [custom, setCustom] = useState(Math.max(0, initial.custom));
  const [style, setStyle] = useState<PomodoroStyle>(initialPomodoro.style);
  const [focus, setFocus] = useState(initialPomodoro.focusMinutes ?? 40);
  const [brk, setBrk] = useState(initialPomodoro.breakMinutes ?? 8);
  const [endBy, setEndBy] = useState(view.study?.endBy ?? '');
  const [text, setText] = useState('');
  const save = useSaveDayStudyPlan();
  const parse = useParseStudyPlan();

  const target =
    extra === 'planned' ? null : extra === 'custom' ? custom : view.routineMinutes + Number(extra);
  const owed = view.catchUpMinutes + view.vacationMinutes;

  const pomodoro: PomodoroChoice =
    style === 'custom' ? { style, focusMinutes: focus, breakMinutes: brk } : { style };

  const readText = () => {
    if (!text.trim()) return;
    parse.mutate(text.trim(), {
      onSuccess: ({ plan }) => {
        if (plan.targetMinutes != null) {
          setExtra('custom');
          setCustom(plan.targetMinutes);
        }
        if (plan.endBy) setEndBy(plan.endBy);
        if (plan.pomodoro) {
          setStyle(plan.pomodoro.style);
          if (plan.pomodoro.focusMinutes) setFocus(plan.pomodoro.focusMinutes);
          if (plan.pomodoro.breakMinutes != null) setBrk(plan.pomodoro.breakMinutes);
        }
        setText('');
      },
      onError: (e) => toast.error(errorMessage(e)),
    });
  };

  const apply = () => {
    save.mutate(
      {
        date: view.date,
        plan: { targetMinutes: target, endBy: endBy || null, pomodoro },
      },
      {
        onSuccess: () => {
          toast.success(`${dayLabel === 'today' ? 'Today' : 'Tomorrow'}’s study plan is set`);
          onOpenChange(false);
        },
        onError: (e) => toast.error(errorMessage(e)),
      },
    );
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{dayLabel === 'today' ? 'Today’s' : 'Tomorrow’s'} study</SheetTitle>
          <SheetDescription>
            Your routine has {formatDuration(view.routineMinutes)} of study
            {owed > 0 ? `, plus ${owed} min to catch up on earlier days` : ''}.
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="grid gap-5">
          <div className="grid gap-2">
            <p className="text-[14px] font-medium">Study time</p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Study time">
              {EXTRAS.map((e) => (
                <button
                  key={e.value}
                  type="button"
                  role="radio"
                  aria-checked={extra === e.value}
                  onClick={() => setExtra(e.value)}
                  className={cn(
                    'h-9 rounded-full border px-3.5 text-[14px] font-medium transition-colors',
                    extra === e.value
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-input bg-card hover:bg-muted',
                  )}
                >
                  {e.label}
                </button>
              ))}
            </div>
            {extra === 'custom' ? (
              <Stepper
                label="Study time"
                value={custom}
                onChange={setCustom}
                min={0}
                max={720}
                step={15}
                format={(v) => (v === 0 ? 'No study' : formatDuration(v))}
              />
            ) : null}
          </div>

          <div className="grid gap-2">
            <p className="text-[14px] font-medium">Pomodoro</p>
            <Segmented
              ariaLabel="Pomodoro style"
              value={style}
              onValueChange={setStyle}
              options={[
                { value: 'classic', label: '25 / 5' },
                { value: 'deep', label: '50 / 10' },
                { value: 'custom', label: 'Your own' },
              ]}
              className="w-full"
            />
            {style === 'custom' ? (
              <div className="flex flex-wrap items-center gap-3">
                <Stepper
                  label="Focus"
                  value={focus}
                  onChange={setFocus}
                  min={5}
                  max={120}
                  step={5}
                  format={(v) => `${v} focus`}
                />
                <Stepper
                  label="Break"
                  value={brk}
                  onChange={setBrk}
                  min={0}
                  max={30}
                  step={1}
                  format={(v) => `${v} break`}
                />
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-3">
            <label htmlFor="study-end-by" className="text-[14px] font-medium">
              Finish by <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <Input
              id="study-end-by"
              type="time"
              className="w-32"
              value={endBy}
              onChange={(e) => setEndBy(e.target.value)}
            />
          </div>

          <div className="grid gap-2">
            <label htmlFor="study-plan-text" className="text-[14px] font-medium">
              Or type it
            </label>
            <div className="flex gap-2">
              <Input
                id="study-plan-text"
                placeholder="e.g. 2 hours of 50/10, done by 11"
                value={text}
                maxLength={300}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && readText()}
              />
              <Button
                variant="secondary"
                onClick={readText}
                disabled={!text.trim() || parse.isPending}
              >
                Fill in
              </Button>
            </div>
          </div>
        </SheetBody>
        <SheetFooter>
          <Button size="lg" className="flex-1" onClick={apply} disabled={save.isPending}>
            Save plan
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
