import { Check, Copy, Plug, Unplug } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import { Button } from '@/components/ui/button';
import { ListSection } from '@/components/ui/list-section';
import { useDisconnectApp, useMcpInfo } from '../api';

const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/**
 * "Connect with Claude": the MCP server address to add as a custom connector, and the apps
 * that are connected now.
 */
export function ConnectSection() {
  const { data } = useMcpInfo();
  const disconnect = useDisconnectApp();
  const [copied, setCopied] = useState(false);
  if (!data?.enabled || !data.url) return null;
  const url = data.url;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Couldn’t copy. Select the address and copy it instead.');
    }
  };

  return (
    <ListSection
      title="Connect with Claude"
      footer="In Claude, open Settings, then Connectors, and choose Add custom connector. Paste this address, then sign in here and allow access. Claude can then read and change your routine, sessions, day modes, study plan, reminders and milestones."
    >
      <div className="grid gap-2 px-4 py-3.5">
        <div className="flex items-center gap-3 text-[15px]">
          <Plug className="size-[18px] text-muted-foreground" /> MCP server address
        </div>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 select-all truncate rounded-[9px] bg-muted px-3 py-2 text-[13px]">
            {url}
          </code>
          <Button variant="tinted" size="sm" onClick={() => void copy()} aria-label="Copy address">
            {copied ? <Check /> : <Copy />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </div>
      {data.connections.map((c) => (
        <div key={c.id} className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px]">{c.clientName}</p>
            <p className="text-[13px] text-muted-foreground">
              Connected {dateFormat.format(new Date(c.createdAt))}
              {c.lastUsedAt ? ` · last used ${dateFormat.format(new Date(c.lastUsedAt))}` : ''}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive"
            disabled={disconnect.isPending}
            onClick={() => {
              if (!window.confirm(`Disconnect ${c.clientName}? It will lose access right away.`)) {
                return;
              }
              disconnect.mutate(c.id, {
                onSuccess: () => toast.success(`${c.clientName} disconnected`),
                onError: (err) => toast.error(errorMessage(err)),
              });
            }}
          >
            <Unplug /> Disconnect
          </Button>
        </div>
      ))}
    </ListSection>
  );
}
