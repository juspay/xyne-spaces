import { Copy, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { copyTextToClipboard } from '../../../utils/clipboardUtils';
import { buildCallInviteText } from '../../../utils/callControls';
import { useUser } from '../../../hooks/useUsers';
import { DropdownMenuItem } from '../../ui/dropdown-menu';
import { type Call } from '../../../routes/CallHistoryScreen/callHistoryItem.utils';

interface UpcomingCallActionsMenuItemsProps {
  call: Call;
  isOwner: boolean;
  /**
   * Whether to offer Edit. Defaults to `isOwner`; callers pass true for a participant of
   * a direct call, who opens the edit modal restricted to the invite list. Delete stays
   * owner-only regardless.
   */
  canEdit?: boolean;
  onEdit?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
}

/**
 * Shared dropdown items for an upcoming-call action menu: Copy Link, Edit Call, Delete Call.
 * Caller wraps in <DropdownMenu>/<DropdownMenuTrigger>/<DropdownMenuContent> to control
 * trigger styling and content alignment.
 */
export function UpcomingCallActionsMenuItems({
  call,
  isOwner,
  canEdit = isOwner,
  onEdit,
  onCancel,
}: UpcomingCallActionsMenuItemsProps): React.JSX.Element {
  const hostUser = useUser(call.organizerId ?? call.createdByUserId);

  const handleCopyLink = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (!call.roomLink) {
      toast.error('No link available');
      return;
    }
    const text = buildCallInviteText({
      title: call.title,
      hostName: hostUser?.name,
      roomLink: call.roomLink,
      status: call.status,
      startsAt: call.startsAt,
      endsAt: call.endsAt,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      timezone: call.timezone,
    });
    copyTextToClipboard(text)
      .then(() => toast.success('Invite copied to clipboard'))
      .catch(() => toast.error('Failed to copy link'));
  };

  return (
    <>
      <DropdownMenuItem
        onClick={handleCopyLink}
        data-track-category='CALLS'
        data-track-name='COPY_UPCOMING_CALL_LINK'
        data-testid='copy-upcoming-call-link'
        className='flex items-center gap-2 text-sm font-medium rounded-lg'
      >
        <Copy className='size-4' />
        Copy Link
      </DropdownMenuItem>
      {canEdit && onEdit && (
        <DropdownMenuItem
          onClick={e => {
            e.stopPropagation();
            onEdit();
          }}
          data-track-category='CALLS'
          data-track-name='EDIT_UPCOMING_CALL'
          data-testid='edit-upcoming-call'
          className='flex items-center gap-2 text-sm font-medium rounded-lg'
        >
          <Pencil className='size-4' strokeWidth={2.2} />
          Edit Call
        </DropdownMenuItem>
      )}
      {isOwner && onCancel && (
        <DropdownMenuItem
          onClick={e => {
            e.stopPropagation();
            onCancel();
          }}
          data-track-category='CALLS'
          data-track-name='CANCEL_UPCOMING_CALL'
          data-testid='delete-upcoming-call'
          className='flex items-center gap-2 text-sm font-medium text-destructive focus:text-destructive rounded-lg'
        >
          <Trash2 className='size-4' strokeWidth={2.2} />
          Delete Call
        </DropdownMenuItem>
      )}
    </>
  );
}
