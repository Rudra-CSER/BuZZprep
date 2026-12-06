import { onboardingAnswersSchema } from '@buzzprep/shared';
import { useMemo } from 'react';
import { PlanPreview } from '../PlanPreview';
import type { Answers } from '../types';

export function ReviewStep({ a }: { a: Answers }) {
  const parsed = useMemo(() => onboardingAnswersSchema.safeParse(a), [a]);
  if (!parsed.success) {
    return (
      <ul className="grid gap-1 rounded-[12px] bg-muted p-4 text-[14px] text-destructive">
        {parsed.error.issues.slice(0, 6).map((i) => (
          <li key={i.path.join('.')}>
            {i.path.join(' › ')}: {i.message}
          </li>
        ))}
      </ul>
    );
  }
  return <PlanPreview answers={parsed.data} />;
}
