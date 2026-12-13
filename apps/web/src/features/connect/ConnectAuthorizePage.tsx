import { useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorMessage } from '@/api/client';
import { Button } from '@/components/ui/button';
import { useMe } from '@/features/auth/api';
import { AuthFrame } from '@/features/auth/components/AuthFrame';

interface ConnectRequest {
  clientName: string;
  redirectHost: string;
  expiresAt: string;
}

/**
 * The consent step of "Connect with Claude": an app such as Claude asks to use this account
 * through the MCP server. Reached from the server's /oauth/authorize, signed in.
 */
export function ConnectAuthorizePage() {
  const [params] = useSearchParams();
  const id = params.get('request') ?? '';
  const { data: me } = useMe();
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data, isPending, isError } = useQuery({
    queryKey: ['mcp-request', id],
    queryFn: () => api<{ request: ConnectRequest }>(`/v1/mcp/requests/${encodeURIComponent(id)}`),
    enabled: id.length > 0,
    retry: false,
  });

  const answer = async (choice: 'approve' | 'deny') => {
    setBusy(choice);
    setError(null);
    try {
      const { redirectTo } = await api<{ redirectTo: string }>(
        `/v1/mcp/requests/${encodeURIComponent(id)}/${choice}`,
        { method: 'POST' },
      );
      window.location.assign(redirectTo);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };

  if (!id || isError) {
    return (
      <AuthFrame
        title="This link has expired"
        subtitle="Go back to the app you were connecting and start again."
        footer={null}
      >
        <span />
      </AuthFrame>
    );
  }
  if (isPending || !data) {
    return (
      <AuthFrame title="Connect an app" subtitle="Loading…" footer={null}>
        <span />
      </AuthFrame>
    );
  }

  const { clientName, redirectHost } = data.request;
  return (
    <AuthFrame
      title={`Allow ${clientName}?`}
      subtitle={`${clientName} wants to use your buZZprep account${me ? ` (${me.user.email})` : ''}.`}
      footer={`You’ll go back to ${redirectHost}. You can disconnect it any time under Profile, Connect with Claude.`}
    >
      <div className="grid gap-4">
        <div className="flex gap-3 rounded-[14px] border bg-card p-4 text-[14px] leading-snug">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
          <p>
            It will be able to see and change your routine, sessions, day modes and vacation days,
            study plans, reminders and plan milestones. It can’t see your password or journal.
          </p>
        </div>
        {error && <p className="text-[14px] text-destructive">{error}</p>}
        <Button size="lg" disabled={busy !== null} onClick={() => void answer('approve')}>
          {busy === 'approve' ? 'Allowing…' : 'Allow'}
        </Button>
        <Button
          size="lg"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void answer('deny')}
        >
          Don’t allow
        </Button>
      </div>
    </AuthFrame>
  );
}
