import { ReactElement } from 'react';
import { CalendarClock, KeyRound, MonitorSmartphone } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/utils/classNames';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { useClawDevices } from '@/hooks/useClawDevices';
import { ClawDeviceSigningError, type ClawDeviceRevokeTarget } from '@/services/claw/clawDevice';
import type { ClawDevicesProps } from './ClawDevices.types';
import { formatDay, isRevoking } from './ClawDevices.utils';

/**
 * The browsers the user approved with a passkey to start Claw runs and open their history, and
 * the scheduled jobs allowed to run without them. Lists and revokes; a browser is approved on
 * its first send, and a job where it is scheduled.
 */
export function ClawDevices({ className }: ClawDevicesProps): ReactElement {
  const { data, isLoading, isError, revoke, revoking, changePasskeys, changingPasskeys } =
    useClawDevices();

  const revokeAndReport = async (target: ClawDeviceRevokeTarget, done: string): Promise<void> => {
    try {
      await revoke(target);
      toast.success(done);
    } catch (err) {
      const said = err instanceof ClawDeviceSigningError;
      if (said && err.reason === 'passkey-cancelled') return;
      toast.error(said ? err.message : "Couldn't revoke. Try again.");
    }
  };

  const changeAndReport = async (
    change: 'add' | { remove: string },
    done: string,
  ): Promise<void> => {
    try {
      await changePasskeys(change);
      toast.success(done);
    } catch (err) {
      const said = err instanceof ClawDeviceSigningError;
      if (said && err.reason === 'passkey-cancelled') return;
      toast.error(said ? err.message : "Couldn't change your passkeys. Try again.");
    }
  };

  // One passkey prompt at a time.
  const asking = !!revoking || !!changingPasskeys;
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
            Browsers you approved with your passkey can start runs and open your history for 30
            days. Scheduled jobs you approved run without you for 90 days, or until you revoke them;
            renew one by approving its job again. Signing out ends all of these.
          </p>
        </div>
        {!!data?.passkeys.length && (
          <Button
            size='default'
            variant='outline'
            disabled={asking}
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
                  disabled={asking}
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
                  disabled={asking}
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
        </div>
      )}

      {data && data.passkeys.length > 0 && (
        <div className='mt-3 rounded-2xl border border-border bg-muted/40'>
          <ul className='divide-y divide-border'>
            {data.passkeys.map(passkey => (
              <Row
                key={passkey.id}
                icon={<KeyRound className='size-4 text-muted-foreground' />}
                title={passkey.name || 'Passkey'}
                detail={`Passkey · added ${formatDay(passkey.createdAt)}`}
                action='Remove'
                busy={
                  typeof changingPasskeys === 'object' && changingPasskeys.remove === passkey.id
                }
                disabled={asking}
                // The last one stays: without a passkey every approval starts over by email.
                onRevoke={
                  data.passkeys.length > 1
                    ? (): void =>
                        void changeAndReport(
                          { remove: passkey.id },
                          'Passkey removed, with everything it approved',
                        )
                    : undefined
                }
              />
            ))}
          </ul>
          <div className='flex items-center justify-between gap-3 border-t border-border px-4 py-2.5'>
            <p className='text-xs text-muted-foreground'>
              {data.passkeys.length > 1
                ? 'Any of these can approve a browser, job or connection.'
                : 'Add a backup on another device, so losing this one doesn’t lock you out.'}
            </p>
            <Button
              size='default'
              variant='outline'
              disabled={asking}
              onClick={() => void changeAndReport('add', 'Passkey added')}
              data-track-category='claw-settings'
              data-track-name='ADD_PASSKEY'
            >
              {changingPasskeys === 'add' ? 'Adding…' : 'Add a passkey'}
            </Button>
          </div>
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
  action = 'Revoke',
  busy,
  disabled,
  onRevoke,
}: {
  icon?: ReactElement | undefined;
  title: string;
  badge?: string | undefined;
  detail: string;
  action?: 'Revoke' | 'Remove' | undefined;
  busy: boolean;
  disabled: boolean;
  /** Absent when it can't be removed. */
  onRevoke: (() => void) | undefined;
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
    {onRevoke && (
      <Button
        size='default'
        variant='ghost'
        disabled={disabled}
        onClick={onRevoke}
        data-track-category='claw-settings'
        data-track-name={action === 'Remove' ? 'REMOVE_PASSKEY' : 'REVOKE_DEVICE'}
      >
        {busy ? (action === 'Remove' ? 'Removing…' : 'Revoking…') : action}
      </Button>
    )}
  </li>
);
