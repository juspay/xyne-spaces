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
  unshareFailure,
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
 * Lets a person who can see a thread's hidden values choose who else sees them, among the
 * people mentioned in the thread. The list shows everyone with a tick for those who have access:
 * by a role (their own thread, channel admin, on the ticket), which cannot be changed here, or by
 * a share, which this dialog adds and removes. Nothing changes until the user saves.
 */
export function ShareHiddenValuesDialog({
  conversationId,
  open,
  onOpenChange,
}: ShareHiddenValuesDialogProps): ReactElement {
  const usersById = useUsersById();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  // The people ticked to have a share once saved.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setState({ status: 'loading' });
    try {
      const share = await getConversationShare(conversationId);
      setSelected(new Set(share.people.filter(p => p.grantId).map(p => p.userId)));
      setState({ status: 'ready', share });
    } catch {
      setState({ status: 'error' });
    }
  }, [conversationId]);

  useEffect(() => {
    if (open) {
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

  const people = state.status === 'ready' ? state.share.people : [];
  const canShare = state.status === 'ready' && state.share.canShare;
  const changeable = people.filter(person => !person.hasAccessByRole);
  const toAdd = changeable.filter(person => !person.grantId && selected.has(person.userId));
  const toRemove = changeable.filter(person => person.grantId && !selected.has(person.userId));
  const hasChanges = toAdd.length > 0 || toRemove.length > 0;

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      if (toAdd.length > 0) {
        await shareConversationValues(
          conversationId,
          toAdd.map(person => person.userId),
        );
      }
    } catch (error) {
      toast.error(shareErrorMessage(error));
      // Show what is true now.
      void load();
      setSaving(false);
      return;
    }
    // Removals are told apart from shares: a failed one says so, and one that is already gone
    // (someone else removed it, or the mention was edited out) is simply done.
    let removalProblem: 'forbidden' | 'failed' | null = null;
    for (const person of toRemove) {
      try {
        await unshareConversationValues(person.grantId as string);
      } catch (error) {
        const failure = unshareFailure(dlpErrorCode(error));
        if (failure !== 'done') {
          removalProblem = failure;
        }
      }
    }
    setSaving(false);
    if (removalProblem) {
      toast.error(
        removalProblem === 'forbidden'
          ? 'A share could not be removed: only the person who shared it, or an admin, can remove it.'
          : 'A share could not be removed. Try again.',
      );
      void load();
      return;
    }
    toast.success("Access to this thread's hidden values was updated");
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title='Share hidden values'
      description='Choose who can see the hidden values in this thread.'
      className='w-full max-w-md'
    >
      {/* The Dialog's own title and description are for screen readers only: show them here. */}
      <div className='flex flex-col gap-4 p-6'>
        <div className='flex flex-col gap-1.5'>
          <h2 className='text-base font-semibold text-foreground'>Share hidden values</h2>
          <p className='text-sm text-muted-foreground'>
            People you tick can see every hidden value in this thread, including ones added later.
            Each share is recorded under your name.
          </p>
        </div>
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
            You cannot share the hidden values of this thread. Ask the person who started it, the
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
          <>
            <p className='text-xs font-medium uppercase tracking-wide text-muted-foreground'>
              Mentioned in this thread
            </p>
            <ul className='-mt-2 flex max-h-72 flex-col gap-0.5 overflow-y-auto'>
              {people.map(person => {
                const byRole = person.hasAccessByRole;
                const note = byRole
                  ? 'Already has access'
                  : person.grantId
                    ? `Shared${person.sharedBy ? ` by ${nameOf(person.sharedBy)}` : ''}`
                    : null;
                return (
                  <li
                    key={person.userId}
                    className='flex items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-muted/60'
                  >
                    <div className='flex min-w-0 items-center gap-2'>
                      <Checkbox
                        checked={byRole || selected.has(person.userId)}
                        disabled={byRole || saving}
                        onChange={(checked): void => toggle(person.userId, checked)}
                        label=''
                        ariaLabel={
                          byRole
                            ? `${nameOf(person.userId)} already has access`
                            : `Share with ${nameOf(person.userId)}`
                        }
                        size='sm'
                      />
                      <Avatar userId={person.userId} size='sm' showActiveStatus={false} />
                      <span className='truncate text-sm'>{nameOf(person.userId)}</span>
                    </div>
                    {note && <span className='shrink-0 text-xs text-muted-foreground'>{note}</span>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <div className='flex justify-end gap-2 border-t border-border pt-4'>
          <Button variant='outline' size='sm' onClick={(): void => onOpenChange(false)}>
            {canShare && changeable.length > 0 ? 'Cancel' : 'Close'}
          </Button>
          {canShare && changeable.length > 0 && (
            <Button
              size='sm'
              disabled={!hasChanges}
              loading={saving}
              onClick={(): void => void save()}
            >
              Save
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
