import { useState } from 'react';
import { Logo } from '@/components/Logo';
import { useMe } from '@/features/auth/api';
import { useSetupAssistant } from './api';
import { SetupChat } from './chat/SetupChat';
import { SetupWizard } from './SetupWizard';
import type { Answers } from './types';

/**
 * First-run setup. With an AI provider on the server it is a chat that understands free-form
 * answers; otherwise (or on request) the step-by-step forms. Both end in the same generator.
 */
export function OnboardingPage() {
  const me = useMe();
  const assistant = useSetupAssistant();
  const [mode, setMode] = useState<'chat' | 'wizard'>('chat');
  const [seed, setSeed] = useState<Answers | null>(null);

  if (me.isPending || assistant.isPending) {
    return (
      <div className="flex min-h-dvh items-center justify-center" aria-busy="true">
        <Logo className="size-10 animate-pulse rounded-[12px]" />
      </div>
    );
  }

  const user = me.data?.user;
  const chatAvailable = !!user && assistant.data?.available === true;
  if (!chatAvailable || mode === 'wizard') {
    return (
      <SetupWizard
        key={seed ? 'from-chat' : 'plain'}
        initial={seed}
        onSwitchToChat={chatAvailable ? () => setMode('chat') : undefined}
      />
    );
  }
  return (
    <SetupChat
      user={user}
      assistant={assistant.data!}
      onUseWizard={(answers) => {
        setSeed(answers);
        setMode('wizard');
      }}
    />
  );
}
