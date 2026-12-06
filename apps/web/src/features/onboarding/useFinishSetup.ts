import type { OnboardingAnswersInput } from '@buzzprep/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import { completeOnboarding } from './api';

/** Save the answers, generate the plan, and go to Today. */
export function useFinishSetup(onDone?: () => void) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const finish = async (answers: OnboardingAnswersInput) => {
    setBusy(true);
    try {
      await completeOnboarding(answers);
      onDone?.();
      await qc.invalidateQueries();
      toast.success('Your plan is ready');
      navigate('/', { replace: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { finish, busy };
}
