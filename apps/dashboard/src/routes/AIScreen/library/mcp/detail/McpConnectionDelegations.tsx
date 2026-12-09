import { type ReactElement, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/Switch';
import { useAuth } from '@/hooks/useAuth';
import {
  listClawConnectionDelegations,
  setClawConnectionDelegation,
  type ClawConnectionFeature,
} from '@/services/claw/clawDevice';

interface Toggle {
  feature: ClawConnectionFeature;
  label: string;
  hint: string;
}

const TOGGLES: readonly Toggle[] = [
  {
    feature: 'whatsapp',
    label: 'Allow on WhatsApp',
    hint: 'Writes you approve from WhatsApp can use this connection.',
  },
  {
    feature: 'gmail-inbox',
    label: 'Allow for the Gmail inbox',
    hint: 'Claw can watch and read your inbox for proactive suggestions.',
  },
  {
    feature: 'app-connectors',
    label: 'Allow in apps',
    hint: 'Apps your agents build can call this connection.',
  },
  {
    feature: 'automation-approve',
    label: "Let others approve my automations' writes",
    hint: 'People in your workspace can approve writes from automations you own.',
  },
];

/**
 * Where this connection may be used without this browser (WhatsApp, the Gmail inbox, apps,
 * automation approvals by others). Turning one on is signed by this browser's device (asking
 * for the passkey when it isn't approved); turning it off just removes the grant.
 */
export function McpConnectionDelegations({ serverType }: { serverType: string }): ReactElement {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ['claw-connection-delegations', user?.id];
  const delegations = useQuery({
    queryKey,
    queryFn: listClawConnectionDelegations,
    enabled: !!user?.id,
    staleTime: 60 * 1000,
  });
  const [busy, setBusy] = useState<ClawConnectionFeature | null>(null);

  const allowed = (feature: ClawConnectionFeature): boolean =>
    (delegations.data ?? []).some(d => d.server === serverType && d.feature === feature);

  const toggle = async (feature: ClawConnectionFeature, next: boolean): Promise<void> => {
    setBusy(feature);
    try {
      await setClawConnectionDelegation({ server: serverType, feature }, next);
      await queryClient.invalidateQueries({ queryKey });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not change this setting.');
    } finally {
      setBusy(null);
    }
  };

  const toggles = TOGGLES.filter(t => t.feature !== 'gmail-inbox' || serverType === 'google');

  return (
    <div className='flex w-full flex-col gap-3 rounded-2xl border border-border p-4'>
      <div className='flex flex-col gap-0.5'>
        <span className='text-sm font-medium text-foreground'>Use without this browser</span>
        <span className='text-xs leading-4 text-muted-foreground'>
          Claw only opens this connection when you approve from a browser you&apos;ve approved, or
          where you allow it here.
        </span>
      </div>
      {delegations.isError ? (
        <span className='text-xs text-destructive'>Couldn&apos;t load these settings.</span>
      ) : (
        toggles.map(t => (
          <div key={t.feature} className='flex items-center justify-between gap-4'>
            <div className='flex min-w-0 flex-col gap-0.5'>
              <span className='text-sm text-foreground'>{t.label}</span>
              <span className='text-xs leading-4 text-muted-foreground'>{t.hint}</span>
            </div>
            <Switch
              checked={allowed(t.feature)}
              onCheckedChange={(next): void => void toggle(t.feature, next)}
              disabled={delegations.isLoading || busy !== null}
              aria-label={t.label}
              data-track-category='Claw MCP'
              data-track-name={`McpDelegation:${t.feature}`}
            />
          </div>
        ))
      )}
    </div>
  );
}
