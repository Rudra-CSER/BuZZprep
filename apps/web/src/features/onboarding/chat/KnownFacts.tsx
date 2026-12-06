import { summarizeSetupFacts, type SetupFacts } from '@buzzprep/shared';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { useId, useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * "What I know": everything the chat has understood so far, topic by topic, plus the time zone
 * taken from the device (which it never asks about).
 */
export function KnownFacts({
  facts,
  deviceZone,
  known,
  total,
  onRestart,
}: {
  facts: SetupFacts;
  deviceZone: string;
  known: number;
  total: number;
  onRestart: () => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const lines = summarizeSetupFacts(facts);
  const zone = facts.timezone ?? deviceZone;

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-3 text-[14px]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-1 rounded-md font-medium text-foreground"
        >
          What I know
          <span className="text-muted-foreground tabular">
            · {known} of {total}
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              'size-4 text-muted-foreground transition-transform',
              open && 'rotate-180',
            )}
          />
        </button>
        <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
          <Globe aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{zone.replace(/_/g, ' ')}</span>
        </span>
      </div>
      {open && (
        <div id={panelId} className="grid gap-3 rounded-[14px] border bg-card px-4 py-3.5">
          <dl className="grid gap-2 text-[14px]">
            {lines.map((line) => (
              <div
                key={line.topic}
                className="grid grid-cols-[1.1rem_6.2rem_1fr] items-baseline gap-x-1.5"
              >
                <span aria-hidden className="text-success">
                  {line.value ? <Check className="size-3.5 translate-y-0.5" /> : null}
                </span>
                <dt className="text-muted-foreground">{line.label}</dt>
                <dd className={cn('min-w-0', !line.value && 'text-muted-foreground/70')}>
                  {line.value ?? 'not yet'}
                </dd>
              </div>
            ))}
            <div className="grid grid-cols-[1.1rem_6.2rem_1fr] items-baseline gap-x-1.5">
              <span aria-hidden className="text-success">
                <Check className="size-3.5 translate-y-0.5" />
              </span>
              <dt className="text-muted-foreground">Time zone</dt>
              <dd>
                {zone.replace(/_/g, ' ')}{' '}
                <span className="text-muted-foreground">
                  · {facts.timezone ? 'you told me' : 'from this device'}
                </span>
              </dd>
            </div>
          </dl>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onRestart();
            }}
            className="w-fit text-[13px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Start the chat over
          </button>
        </div>
      )}
    </div>
  );
}
