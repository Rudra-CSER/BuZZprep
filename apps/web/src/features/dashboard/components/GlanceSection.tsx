import { logicalDateOf } from '@buzzprep/shared';
import { DateTime } from 'luxon';
import { Bell, BellOff, BookOpen, ChevronRight, Flag, MoonStar } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { DashboardResponse } from '@/api/types';
import { ListSection } from '@/components/ui/list-section';
import { useTimeContext } from '@/features/profile/hooks/useTimeContext';
import { hoursLabel, instantTime, relativeDay } from '@/lib/format';
import { cn } from '@/lib/utils';

function Row({
  to,
  icon,
  title,
  detail,
}: {
  to: string;
  icon: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <Link to={to} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/50">
      <span className="shrink-0 text-muted-foreground [&_svg]:size-[18px]">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px]">{title}</span>
        {detail && (
          <span className="block truncate text-[13px] text-muted-foreground tabular">{detail}</span>
        )}
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

/**
 * Everything beyond today, in one card: the last 7 days, learning, the next reminder, the next
 * milestone and tonight's journal, one line each.
 */
export function GlanceSection({ data, hour12 }: { data: DashboardResponse; hour12: boolean }) {
  const t = useTimeContext();
  const studyMinutes = data.week.days.reduce((s, d) => s + d.studyMinutes, 0);
  const { dsa, systemDesign: sd } = data;
  const reminder = data.nextReminder;
  const pushOff = data.push.devices === 0;
  const milestone = data.plan?.upcomingMilestones?.[0];
  const { evening, eveningDone } = data.journal;

  const learning =
    dsa.attempted === 0 && sd.conceptsCompleted === 0
      ? 'Nothing logged yet'
      : `${dsa.independent + dsa.hints + dsa.editorial} problems solved · ${sd.conceptsCompleted}/${sd.concepts} design concepts`;

  return (
    <ListSection title="This week">
      <div className="grid gap-3 px-4 py-3.5">
        <div className="flex items-end justify-between gap-2" aria-hidden>
          {data.week.days.map((d) => {
            const ratio = d.planned > 0 ? d.done / d.planned : 0;
            return (
              <div key={d.date} className="flex flex-1 flex-col items-center gap-1">
                <div className="relative h-9 w-full max-w-6 overflow-hidden rounded-[6px] bg-muted">
                  <div
                    className={cn(
                      'absolute inset-x-0 bottom-0 rounded-[6px]',
                      ratio >= 1 ? 'bg-primary' : 'bg-primary/55',
                    )}
                    style={{ height: `${d.planned === 0 ? 0 : Math.max(8, ratio * 100)}%` }}
                  />
                </div>
                <span
                  className={cn(
                    'text-[11px] text-muted-foreground',
                    d.date === data.today && 'font-semibold text-foreground',
                  )}
                >
                  {DateTime.fromISO(d.date).toFormat('ccc').slice(0, 2)}
                </span>
              </div>
            );
          })}
        </div>
        <p className="text-[14px] text-muted-foreground">
          <span className="font-semibold text-foreground tabular">
            {data.week.percent !== null ? `${data.week.percent}%` : '—'}
          </span>{' '}
          of planned sessions ·{' '}
          <span className="font-semibold text-foreground tabular">{hoursLabel(studyMinutes)}</span>{' '}
          studied
        </p>
      </div>
      <Row
        to="/learn"
        icon={<BookOpen />}
        title="Learning"
        detail={dsa.dueRevisions > 0 ? `${learning} · ${dsa.dueRevisions} to revise` : learning}
      />
      {milestone && (
        <Row
          to="/profile/plan"
          icon={<Flag />}
          title={milestone.title}
          detail={`Milestone · ${relativeDay(milestone.dueDate, data.today)}`}
        />
      )}
      {pushOff ? (
        <Row
          to="/profile/notifications"
          icon={<BellOff className="text-warning" />}
          title="Turn on notifications"
          detail={
            data.push.serverEnabled
              ? 'Reminders can’t reach this device yet'
              : 'Push isn’t set up on this server yet'
          }
        />
      ) : (
        reminder && (
          <Row
            to="/profile/notifications"
            icon={<Bell />}
            title={reminder.title}
            detail={`${relativeDay(logicalDateOf(reminder.fireAt, t), data.today)} at ${instantTime(reminder.fireAt, data.timezone, hour12)}`}
          />
        )
      )}
      <Row
        to={eveningDone ? `/journal/${data.today}` : '/journal/tonight'}
        icon={<MoonStar />}
        title={
          eveningDone
            ? 'Tonight’s journal is done'
            : evening
              ? 'Finish tonight’s journal'
              : 'Tonight’s journal'
        }
        detail={eveningDone || evening ? undefined : 'Talk through what you studied today'}
      />
    </ListSection>
  );
}
