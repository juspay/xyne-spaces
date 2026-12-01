import { useEffect, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Lock } from 'lucide-react';
import { Dialog } from '../../ui/Dialog';
import Button from '../../ui/Button';
import Textarea from '../../ui/Textarea';
import { useUser } from '../../../hooks/useUsers';
import { getUserDisplayName } from '../../../utils/userDisplayName';
import {
  dependencyErrorMessage,
  nudgeBlocker,
  type DependencyGatePreviewBlocker,
} from '../../../services/clients/dependenciesApi';
import { DependencyDialogFrame } from './DependencyDialogFrame';
import { formatShortDate } from './dependencyPresentation';
import { rememberDependencyOverride, useDependencyGateStore } from './dependencyGateStore';

const plural = (count: number, one: string, many = `${one}s`): string => (count === 1 ? one : many);

const AssigneeName = ({ userId }: { userId: string | null }): ReactElement => {
  const user = useUser(userId && !userId.startsWith('group:') ? userId.replace(/^user:/, '') : '');
  if (!userId) return <>Unassigned</>;
  return <>{user ? getUserDisplayName(user) : '…'}</>;
};

const BlockerRow = ({
  blocker,
  canNudge,
}: {
  blocker: DependencyGatePreviewBlocker;
  canNudge: boolean;
}): ReactElement => {
  const [nudging, setNudging] = useState(false);
  const eta = formatShortDate(blocker.eta);
  const nudge = async (): Promise<void> => {
    setNudging(true);
    try {
      await nudgeBlocker(blocker.edgeId);
      toast.success('Asked the owner for an update');
    } catch (error) {
      toast.error(dependencyErrorMessage(error, 'Could not send the nudge'));
    } finally {
      setNudging(false);
    }
  };
  return (
    <li className='flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2'>
      <div className='min-w-0'>
        <p className='truncate text-sm font-medium text-foreground'>
          {blocker.xyneId ? `${blocker.xyneId} · ` : ''}
          {blocker.title}
        </p>
        <p className='text-xs text-muted-foreground'>
          {blocker.stageName} · needs {blocker.needsStageName ?? 'Completed'}
          {eta ? ` · ETA ${eta}` : ''} · <AssigneeName userId={blocker.assignedTo} />
          {blocker.strength === 'HARD' ? ' · hard gate' : ''}
        </p>
      </div>
      {canNudge && (
        <Button variant='outline' size='sm' loading={nudging} onClick={() => void nudge()}>
          Nudge
        </Button>
      )}
    </li>
  );
};

/**
 * The one dialog for a gated stage move, mounted once at the app root. `confirmDependencyMove`
 * opens it. A soft gate needs a reason; a hard gate refuses the move unless the viewer is a
 * workspace admin, who must also give a reason.
 */
export const DependencyGateHost = (): ReactElement | null => {
  const pending = useDependencyGateStore(state => state.pending);
  const close = useDependencyGateStore(state => state.close);
  const [reason, setReason] = useState('');

  useEffect(() => {
    setReason('');
  }, [pending]);

  if (!pending) return null;
  const { preview } = pending;
  const total = preview.blockers.length + preview.restrictedCount;
  // A hard gate has no override, for anyone: the way past it is to change the dependency.
  const refused = preview.hard;
  const target =
    pending.stageName ?? (pending.statusV2 === 'CANCELLED' ? 'Cancelled' : 'Completed');
  const trimmed = reason.trim();
  const heading = refused
    ? `Can't move to ${target} yet`
    : `Waiting on ${total} ${plural(total, 'ticket')} before ${target}`;
  const blurb = refused
    ? `A hard dependency stops this ticket from reaching ${target} until the work it waits on is done. To move it sooner, remove the dependency or change it to a warning.`
    : `${target} is guarded by unfinished work. You can still move it, with a reason.`;

  const settle = (proceed: boolean): void => {
    if (proceed) {
      rememberDependencyOverride(
        pending.ticketId,
        pending.stageName ?? `status:${pending.statusV2}`,
        { reason: trimmed },
      );
    }
    pending.resolve(proceed);
    close();
  };

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) settle(false);
      }}
      title={heading}
      description={blurb}
      className='max-w-lg'
      testId='dependency-gate-dialog'
    >
      <DependencyDialogFrame title={heading} description={blurb}>
        <ul className='flex flex-col gap-2'>
          {preview.blockers.map(blocker => (
            <BlockerRow key={blocker.edgeId} blocker={blocker} canNudge />
          ))}
          {preview.restrictedCount > 0 && (
            <li className='flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted-foreground'>
              <Lock className='size-3.5' aria-hidden />
              {preview.restrictedCount} restricted {plural(preview.restrictedCount, 'ticket')}
            </li>
          )}
        </ul>

        {!refused && (
          <label
            htmlFor='dependency-gate-reason-input'
            className='flex flex-col gap-1.5 text-sm font-medium text-foreground'
          >
            Reason for moving anyway
            <Textarea
              id='dependency-gate-reason-input'
              value={reason}
              onChange={event => setReason(event.target.value)}
              maxLength={500}
              placeholder='Recorded on the ticket and shown to the blocker’s owner'
              data-testid='dependency-gate-reason'
            />
          </label>
        )}

        <div className='flex justify-end gap-2'>
          <Button variant='outline' onClick={() => settle(false)}>
            {refused ? 'Close' : 'Cancel'}
          </Button>
          {!refused && (
            <Button
              disabled={trimmed.length === 0}
              onClick={() => settle(true)}
              data-testid='dependency-gate-confirm'
            >
              Move anyway
            </Button>
          )}
        </div>
      </DependencyDialogFrame>
    </Dialog>
  );
};
