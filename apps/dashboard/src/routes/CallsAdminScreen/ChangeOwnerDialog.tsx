import { useMemo, useState, type ReactElement } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/utils/toast';
import { CallType, UserType, type User } from '@xyne/shared';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox/Checkbox';
import { SearchUserV2 } from '@/components/ui/SearchUser/SearchUserV2';
import { useActiveUsers } from '@/hooks/useUsers';
import { useAuth } from '@/hooks/useAuth';
import {
  callAdminErrorText,
  changeAdminCallOwner,
  type CallAdminCallRow,
} from '@/services/Call/callAdminService';
import { CALLS_ADMIN_TRACK, userLabel } from './CallsAdminScreen.utils';
import { callsAdminPrefix } from './callsAdminQueryKeys';

/**
 * Pick a new owner for a call. Mount it with `key={call?.externalId}` so each call
 * opens with a fresh selection.
 */
export function ChangeOwnerDialog({
  call,
  onClose,
}: {
  call: CallAdminCallRow | null;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const users = useActiveUsers();
  const { user: me } = useAuth();
  const [newOwner, setNewOwner] = useState<User | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [applyToSeries, setApplyToSeries] = useState(false);

  // The backend only accepts active human members of the workspace who already have
  // access to the call, and never the caller themselves unless they already own it. The
  // current owner is a valid pick only with applyToSeries: it moves the series to them.
  const candidates = useMemo(
    () =>
      users.filter(user => {
        if (user.userType !== UserType.USER) return false;
        const isOwner = user.id === call?.owner.id;
        if (isOwner) return applyToSeries;
        return user.id !== me?.id;
      }),
    [users, call?.owner.id, me?.id, applyToSeries],
  );

  const onApplyToSeriesChange = (checked: boolean): void => {
    setApplyToSeries(checked);
    // Without the series, the current owner is no longer a valid pick.
    if (!checked && newOwner?.id === call?.owner.id) setNewOwner(null);
  };

  const changeOwner = useMutation({
    mutationFn: (target: { externalId: string; newOwnerUserId: string }) =>
      changeAdminCallOwner(target.externalId, {
        newOwnerUserId: target.newOwnerUserId,
        applyToSeries,
      }),
    onSuccess: result => {
      toast.success(
        result.transferredCallIds.length > 1
          ? `Owner changed on ${result.transferredCallIds.length} calls`
          : 'Owner changed',
      );
      if (result.warning) toast.warning(result.warning);
      void queryClient.invalidateQueries({ queryKey: callsAdminPrefix });
      onClose();
    },
    onError: error => toast.error(callAdminErrorText(error, 'Could not change the owner')),
  });

  return (
    <Dialog
      open={call !== null}
      onOpenChange={open => {
        if (!open) onClose();
      }}
      title='Change owner'
      description='Move this call to someone who already has access to it'
    >
      <div className='flex flex-col gap-4 p-6'>
        <div className='flex flex-col gap-1.5'>
          <h2 className='text-base font-semibold text-foreground'>Change owner</h2>
          {call && (
            <p className='text-sm text-muted-foreground'>
              {call.title || 'Untitled call'} is owned by {userLabel(call.owner)}. The new owner
              must already be a participant or a member of its channel, and gets full control;{' '}
              {call.type === CallType.HEADLESS
                ? 'the current owner loses access to this recording unless it is shared with them.'
                : 'the current owner stays on the call as a participant.'}
            </p>
          )}
        </div>

        <div className='rounded border border-input'>
          <SearchUserV2
            options={candidates}
            selectedUsers={newOwner ? [newOwner] : []}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            // Single choice: the picker appends, so keep only the latest pick.
            onSelect={selected => setNewOwner(selected[selected.length - 1] ?? null)}
            isOpen={isPickerOpen}
            setIsOpen={setIsPickerOpen}
          />
        </div>

        {call?.recurringSeriesId && (
          <Checkbox
            checked={applyToSeries}
            onChange={onApplyToSeriesChange}
            label='Apply to the whole series (organizer and every upcoming instance)'
            size='sm'
            data-track-category={CALLS_ADMIN_TRACK}
            data-track-name='Change owner: apply to series'
          />
        )}

        <div className='flex justify-end gap-2'>
          <Button
            type='button'
            variant='outline'
            size='default'
            onClick={onClose}
            disabled={changeOwner.isPending}
            data-track-category={CALLS_ADMIN_TRACK}
            data-track-name='Change owner: cancel'
          >
            Cancel
          </Button>
          <Button
            type='button'
            size='default'
            disabled={!newOwner}
            loading={changeOwner.isPending}
            onClick={() => {
              if (call && newOwner) {
                changeOwner.mutate({ externalId: call.externalId, newOwnerUserId: newOwner.id });
              }
            }}
            data-track-category={CALLS_ADMIN_TRACK}
            data-track-name='Change owner: confirm'
          >
            Change owner
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
