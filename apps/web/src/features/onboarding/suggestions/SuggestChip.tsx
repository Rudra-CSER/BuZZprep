import { Check, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';

/** A suggestion you can take or leave: tap to add (plus), tap again to remove (check). */
export function SuggestChip({
  label,
  on,
  onToggle,
}: {
  label: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        'inline-flex h-9 max-w-full items-center gap-1.5 rounded-full border px-3 text-[14px] font-medium transition-colors',
        on
          ? 'border-primary/40 bg-accent text-accent-foreground'
          : 'bg-card text-foreground hover:bg-muted',
      )}
    >
      {on ? (
        <Check aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <Plus aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="truncate">{label}</span>
    </button>
  );
}

/** A labelled group of chips inside a suggestions card. */
export function SuggestRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2">
      <span className="text-[13px] font-medium text-muted-foreground">{label}</span>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
