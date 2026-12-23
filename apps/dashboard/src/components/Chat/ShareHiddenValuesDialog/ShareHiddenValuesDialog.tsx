import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { toast } from 'sonner';
import Avatar from '../../ui/Avatar/Avatar';
import { Button } from '../../ui/Button/Button';
import { Checkbox } from '../../ui/Checkbox/Checkbox';
import { Dialog } from '../../ui/Dialog/Dialog';
import { useUsersById } from '../../../hooks/useUsers';
import {
  dlpErrorCode,
  getConversationShare,
  shareConversationValues,
  unshareConversationValues,
  type DlpConversationShare,
} from '../../../services/dlpService';

export interface ShareHiddenValuesDialogProps {
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; share: DlpConversationShare };

const shareErrorMessage = (error: unknown): string => {
  const code = dlpErrorCode(error);
  if (code === 'CANNOT_SHARE') {
    return 'You cannot share the hidden values of this thread';
  }
  if (code === 'NOT_ELIGIBLE') {
    return 'Some of these people are no longer mentioned in the thread. Reopen and try again.';
  }
  return 'The hidden values could not be shared. Try again.';
};

/**
 * Lets a person who can see a thread's hidden values share them with people mentioned in the
 * thread. Each share is a recorded grant for the whole thread; nothing is shared until the
 * user confirms here.
 */
export function ShareHiddenValuesDialog({
  conversationId,
  open,
  onOpenChange,
}: ShareHiddenValuesDialogProps): ReactElement {
  const usersById = useUsersById();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setState({ status: 'loading' });
    try {
      setState({ status: 'ready', share: await getConversationShare(conversationId) });
    } catch {
      setState({ status: 'error' });
    }
  }, [conversationId]);

  useEffect(() => {
    if (open) {
      setSelected(new Set());
      void load();
    }
  }, [open, load]);

  const nameOf = (userId: string): string => usersById.get(userId)?.name ?? 'Unknown user';

  const toggle = (userId: string, checked: boolean): void => {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) {
        next.add(userId);
      } else {
        next.delete(userId);
      }
      return next;
    });
  };

  const share = async (): Promise<void> => {
    setSaving(true);
    try {
      await shareConversationValues(conversationId, [...selected]);
      toast.success(
        selected.size === 1 ? 'Shared with 1 person' : `Shared with ${selected.size} people`,
      );
      onOpenChange(false);
    } catch (error) {
      toast.error(shareErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (grantId: string): Promise<void> => {
    setRemoving(grantId);
    try {
      await unshareConversationValues(grantId);
      await load();
    } catch (error) {
      const code = dlpErrorCode(error);
      if (code === 'GRANT_NOT_FOUND') {
        // Already removed (by someone else, or when the person left the thread): show the list as it is now.
        await load();
      } else {
        toast.error(
          code === 'CANNOT_UNSHARE'
            ? 'Only the person who shared it, or an admin, can remove this share.'
            : 'The share could not be removed. Try again.',
        );
      }
    } finally {
      setRemoving(null);
    }
  };

  const people = state.status === 'ready' ? state.share.people : [];
  const canShare = state.status === 'ready' && state.share.canShare;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title='Share hidden values'
      description='People you pick can see every hidden value in this thread, including ones added later. The share is recorded under your name.'
      className='w-full max-w-md'
    >
      {/* The Dialog's own title and description are for screen readers only: show them here. */}
      <div className='flex flex-col gap-4 p-6'>
        <div className='flex flex-col gap-1.5'>
          <h2 className='text-base font-semibold text-foreground'>Share hidden values</h2>
          <p className='text-sm text-muted-foreground'>
            People you pick can see every hidden value in this thread, including ones added later.
            The share is recorded under your name.
          </p>
        </div>
        {canShare && people.length > 0 && (
          <p className='text-xs font-medium uppercase tracking-wide text-muted-foreground'>
            Mentioned in this thread
          </p>
        )}
        {state.status === 'loading' && <p className='text-sm text-muted-foreground'>Loading…</p>}
        {state.status === 'error' && (
          <div className='flex items-center justify-between gap-2'>
            <p className='text-sm text-muted-foreground'>The list could not be loaded.</p>
            <Button variant='outline' size='sm' onClick={(): void => void load()}>
              Try again
            </Button>
          </div>
        )}
        {state.status === 'ready' && !canShare && (
          <p className='text-sm text-muted-foreground'>
            You cannot share the hidden values of this thread. Ask the person who sent them, the
            ticket&apos;s assignee or a channel admin.
          </p>
        )}
        {canShare && people.length === 0 && (
          <p className='text-sm text-muted-foreground'>
            Nobody is mentioned in this thread. Mention a person in the thread first, then share
            with them here.
          </p>
        )}
        {canShare && people.length > 0 && (
          <ul className='-mt-2 flex max-h-72 flex-col gap-0.5 overflow-y-auto'>
            {people.map(person => (
              <li
                key={person.userId}
                className='flex items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-muted/60'
              >
                <div className='flex min-w-0 items-center gap-2'>
                  {person.grantId ? (
                    <span className='w-4' />
                  ) : (
                    <Checkbox
                      checked={selected.has(person.userId)}
                      onChange={(checked): void => toggle(person.userId, checked)}
                      label=''
                      ariaLabel={`Share with ${nameOf(person.userId)}`}
                      size='sm'
                    />
                  )}
                  <Avatar userId={person.userId} size='sm' showActiveStatus={false} />
                  <span className='truncate text-sm'>{nameOf(person.userId)}</span>
                </div>
                {person.grantId && (
                  <div className='flex shrink-0 items-center gap-2'>
                    <span className='text-xs text-muted-foreground'>
                      Shared{person.sharedBy ? ` by ${nameOf(person.sharedBy)}` : ''}
                    </span>
                    <Button
                      variant='ghost'
                      size='sm'
                      loading={removing === person.grantId}
                      onClick={(): void => void remove(person.grantId as string)}
                    >
                      Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className='flex justify-end gap-2 border-t border-border pt-4'>
          <Button variant='outline' size='sm' onClick={(): void => onOpenChange(false)}>
            {canShare && people.length > 0 ? 'Cancel' : 'Close'}
          </Button>
          {canShare && people.length > 0 && (
            <Button
              size='sm'
              disabled={selected.size === 0}
              loading={saving}
              onClick={(): void => void share()}
            >
              Share
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
