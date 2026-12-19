import { ReactElement } from 'react';
import { CalendarClock, KeyRound, MonitorSmartphone } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/utils/classNames';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { useClawDevices } from '@/hooks/useClawDevices';
import type { ClawDeviceRevokeTarget } from '@/services/claw/clawDevice';
import type { ClawDevicesProps } from './ClawDevices.types';
import { formatDay, isRevoking } from './ClawDevices.utils';

/**
 * The browsers the user approved with a passkey to start Claw runs and open their history, and
 * the scheduled jobs allowed to run without them. Lists and revokes; a browser is approved on
 * its first send, and a job where it is scheduled.
 */
export function ClawDevices({ className }: ClawDevicesProps): ReactElement {
  const { data, isLoading, isError, revoke, revoking } = useClawDevices();

  const revokeAndReport = async (target: ClawDeviceRevokeTarget, done: string): Promise<void> => {
    try {
      await revoke(target);
      toast.success(done);
    } catch {
      toast.error("Couldn't revoke. Try again.");
    }
  };

  const hasAny = !!data && data.devices.length + data.delegations.length > 0;

  return (
    <section className={className}>
      <div className='mb-4 flex items-start justify-between gap-3'>
        <div>
          <div className='flex items-center gap-2'>
            <MonitorSmartphone className='size-4 text-muted-foreground' />
            <h2 className='text-sm font-semibold text-foreground'>Devices</h2>
          </div>
          <p className='mt-0.5 text-sm text-muted-foreground'>
            Browsers you approved with your passkey can start runs and open your history for 7 days.
            Scheduled jobs you approved run without you for 90 days, or until you revoke them; renew
            one by approving its job again.
          </p>
        </div>
        {hasAny && (
          <Button
            size='sm'
            variant='outline'
            disabled={!!revoking}
            onClick={() => void revokeAndReport({ all: true }, 'Signed out everywhere')}
            data-track-category='claw-settings'
            data-track-name='REVOKE_ALL_DEVICES'
          >
            Sign out everywhere
          </Button>
        )}
      </div>

      {isLoading && <Skeleton className='h-24 w-full rounded-2xl' />}

      {isError && (
        <div className='rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive'>
          Couldn&apos;t load your devices.
        </div>
      )}

      {data && (
        <div className='rounded-2xl border border-border bg-muted/40'>
          <ul className='divide-y divide-border'>
            {data.devices.map(device => {
              const target = { deviceId: device.id };
              return (
                <Row
                  key={device.id}
                  title={device.label || 'Browser'}
                  badge={device.id === data.currentDeviceId ? 'This browser' : undefined}
                  detail={`Approved ${formatDay(device.createdAt)} · expires ${formatDay(device.expiresAt)}`}
                  busy={isRevoking(revoking, target)}
                  onRevoke={() => void revokeAndReport(target, 'Browser revoked')}
                />
              );
            })}
            {data.delegations.map(delegation => {
              const target = { delegationId: delegation.id };
              return (
                <Row
                  key={delegation.id}
                  icon={<CalendarClock className='size-4 text-muted-foreground' />}
                  title={delegation.label || 'Scheduled job'}
                  detail={
                    delegation.until * 1000 > Date.now()
                      ? `Runs on schedule without you · until ${formatDay(delegation.until)}`
                      : `Approval ended ${formatDay(delegation.until)} · approve the job again to keep it running`
                  }
                  busy={isRevoking(revoking, target)}
                  onRevoke={() => void revokeAndReport(target, 'Scheduled job revoked')}
                />
              );
            })}
            {!hasAny && (
              <li className='px-4 py-3 text-sm text-muted-foreground'>
                No approved browsers. You&apos;ll be asked for your passkey when you next send a
                message.
              </li>
            )}
          </ul>
          {data.passkeys.length > 0 && (
            <p className='flex items-center gap-1.5 border-t border-border px-4 py-2.5 text-xs text-muted-foreground'>
              <KeyRound className='size-3.5' />
              Passkeys: {data.passkeys.map(passkey => passkey.name || 'Passkey').join(', ')}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

const Row = ({
  icon,
  title,
  badge,
  detail,
  busy,
  onRevoke,
}: {
  icon?: ReactElement | undefined;
  title: string;
  badge?: string | undefined;
  detail: string;
  busy: boolean;
  onRevoke: () => void;
}): ReactElement => (
  <li className='flex items-center justify-between gap-3 px-4 py-3'>
    <div className={cn('flex min-w-0 items-center', icon && 'gap-2.5')}>
      {icon}
      <div className='min-w-0'>
        <div className='flex min-w-0 items-center gap-2'>
          <p className='truncate text-sm text-foreground'>{title}</p>
          {badge && <Badge variant='secondary'>{badge}</Badge>}
        </div>
        <p className='truncate text-xs text-muted-foreground'>{detail}</p>
      </div>
    </div>
    <Button
      size='sm'
      variant='ghost'
      disabled={busy}
      onClick={onRevoke}
      data-track-category='claw-settings'
      data-track-name='REVOKE_DEVICE'
    >
      {busy ? 'Revoking…' : 'Revoke'}
    </Button>
  </li>
);
