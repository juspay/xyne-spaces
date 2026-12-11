import { format } from 'date-fns';
import { useMemo, useState } from 'react';
import { useSelector } from '@xstate/react';
import { LinkChainSlant, ThreeDotsMenuHorizontal, CheckTickDouble } from '@xyne/icons';
import { Pencil, Trash2 } from 'lucide-react';
import { CallStatus, InvitationResponse, type User } from '@xyne/shared';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { roomActor } from '../../../machines/roomMachine';
import { xyneCalendarActor } from '../../../machines/xyneCalendarMachine';
import { cn } from '../../../utils/classNames';
import { copyTextToClipboard } from '../../../utils/clipboardUtils';
import { buildCallInviteText } from '../../../utils/callControls';
import { dateToIso } from '../../../utils/dateUtils';
import {
  isMeetNotetakerCall,
  meetNotetakerFallbackTitle,
  meetNotetakerStatusText,
} from '../../../utils/meetNotetaker';
import { GoogleMeetTag } from '../../../components/Call/GoogleMeetTag';
import {
  buildParticipantSummary,
  getParticipantDisplayData,
  getPreviewParticipantUsers,
  getCallParticipantCount,
  canEditScheduledCallParticipants,
  isCallActive,
  type Call,
} from '../../CallHistoryScreen/callHistoryItem.utils';
import { isDMChannel } from '../../../components/Chat/ChatDirectory/ChatDirectory.utils';
import { useAllChannels, useAllVisibleChannels } from '../../../hooks/useChannels';
import { formatParticipantText } from '../../../hooks/useCalls';
import { getUserDisplayName } from '../../../utils/userDisplayName';
import Button from '../../../components/ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../components/ui/dropdown-menu';

export interface UpcomingCallRowV2Props {
  call: Call;
  allUsers: User[];
  currentUserId?: string | undefined;
  onJoinCall: (call: Call) => void;
  onEditCall?: ((call: Call) => void) | undefined;
  onCancelCall?: ((call: Call) => void) | undefined;
}

export function UpcomingCallRowV2({
  call,
  allUsers,
  currentUserId,
  onJoinCall,
  onEditCall,
  onCancelCall,
}: UpcomingCallRowV2Props): React.JSX.Element {
  const userMap = useMemo(
    () => new Map(allUsers.map(u => [u.id, { id: u.id, name: getUserDisplayName(u) }])),
    [allUsers],
  );
  const allChannels = useAllChannels();
  const channel = allChannels.find(c => c.id === call.channelId);
  const channelName = channel && !isDMChannel(channel.scopeType) ? channel.name : undefined;

  const isOwner = currentUserId === call.createdByUserId;
  const visibleChannels = useAllVisibleChannels();
  const canEdit = isOwner || canEditScheduledCallParticipants(call, currentUserId, visibleChannels);

  const currentUserParticipant = call.participants?.find(p => p.userId === currentUserId);
  const isUserInvited = !!currentUserParticipant;
  const hasCurrentUserJoined = currentUserParticipant?.response === InvitationResponse.ACCEPTED;
  const currentCallId = useSelector(roomActor, state => state.context.externalId);
  const isUserInThisDevice = currentCallId === call.externalId;

  const isActive = isCallActive(call);
  const isEnded = call.status === CallStatus.ENDED;
  // A Meet sent Xyne Automatic by link: the bot is the one in the meeting, so the row shows
  // its progress and opens the notes; there is nothing to join or share here.
  const isNotetaker = isMeetNotetakerCall(call);
  const navigate = useNavigate();

  const previewParticipantUsers = getPreviewParticipantUsers(
    call.participantPreviewUserIds,
    allUsers,
    currentUserId,
  );
  const fallbackParticipantData = getParticipantDisplayData(
    call.participants,
    allUsers,
    currentUserId,
  );
  const previewUserIds =
    previewParticipantUsers.length > 0
      ? previewParticipantUsers.map(user => user.id)
      : fallbackParticipantData.userIds;
  const participantDisplayNames =
    previewParticipantUsers.length > 0
      ? previewParticipantUsers.map(user => user.name || user.email || 'Unknown')
      : fallbackParticipantData.displayNames;
  const participants = formatParticipantText(
    previewUserIds.map(userId => ({ userId })),
    userMap,
    getCallParticipantCount(call),
  );
  const otherParticipantCount = Math.max(
    getCallParticipantCount(call) - (currentUserParticipant ? 1 : 0),
    previewUserIds.length,
  );
  const participantSummary = buildParticipantSummary(
    participantDisplayNames,
    otherParticipantCount,
  );
  // A notetaker call has no title until its AI title arrives: show "Google Meet (<code>)".
  const title = call.title || meetNotetakerFallbackTitle(call) || participantSummary;
  const startedAtOrScheduled = call.startsAt || call.startedAt;
  const startTime = startedAtOrScheduled ? format(new Date(startedAtOrScheduled), 'h:mm a') : '';

  const [isCopied, setIsCopied] = useState(false);

  const handleOpenCallDetail = (): void => {
    if (isNotetaker) {
      void navigate(`/calls/${call.externalId}/detail`, { state: { call } });
      return;
    }
    xyneCalendarActor.send({
      type: 'OPEN',
      ...(startedAtOrScheduled ? { date: dateToIso(new Date(startedAtOrScheduled)) } : {}),
    });
    xyneCalendarActor.send({ type: 'SELECT_CALL', callId: call.id });
  };

  const handleCopyLink = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (!call.roomLink) {
      toast.error('No link available');
      return;
    }
    const hostId = call.organizerId ?? call.createdByUserId;
    const text = buildCallInviteText({
      ...call,
      roomLink: call.roomLink,
      hostName: userMap.get(hostId)?.name,
    });
    copyTextToClipboard(text)
      .then(() => {
        setIsCopied(true);
        setTimeout(() => setIsCopied(false), 1500);
      })
      .catch(() => toast.error('Failed to copy link'));
  };

  return (
    <div
      role='button'
      tabIndex={0}
      onClick={handleOpenCallDetail}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpenCallDetail();
        }
      }}
      data-track-category='CALLS'
      data-track-name='OPEN_UPCOMING_CALL_DETAIL'
      className='flex cursor-pointer items-center gap-4 bg-background py-3 pl-5 pr-3.5 hover:bg-accent'
    >
      <div className='w-16 shrink-0 whitespace-nowrap font-mono text-xs font-medium text-muted-foreground/80 tabular-nums'>
        {startTime}
      </div>
      <div className='min-w-0 flex-1'>
        <div className='flex items-center gap-2'>
          <p className='truncate text-sm font-semibold tracking-tight text-foreground'>{title}</p>
          {isNotetaker && <GoogleMeetTag />}
          {isActive && (
            <span className='inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/50 bg-primary/10 py-px pl-1 pr-1.5 text-[10px] font-bold text-status-failure uppercase'>
              <span className='size-1 shrink-0 animate-live-pulse rounded-full bg-status-failure' />
              now
            </span>
          )}
        </div>
        <p className='mt-0.5 truncate text-xs text-muted-foreground'>
          {isNotetaker ? (
            meetNotetakerStatusText(call)
          ) : (
            <>
              {participants}
              {channelName && ` · #${channelName}`}
            </>
          )}
        </p>
      </div>
      <div className='flex shrink-0 items-center gap-1'>
        {!isNotetaker && (
          <button
            type='button'
            onClick={handleCopyLink}
            data-track-category='CALLS'
            data-track-name='COPY_UPCOMING_CALL_LINK'
            aria-label='Copy call link'
            className={cn(
              'flex size-8 items-center justify-center rounded-lg border transition-colors',
              isCopied
                ? 'text-status-success'
                : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {isCopied ? (
              <CheckTickDouble className='size-4' />
            ) : (
              <LinkChainSlant className='size-4' />
            )}
          </button>
        )}
        {!isEnded && isUserInvited && !isNotetaker && (
          <Button
            onClick={e => {
              e.stopPropagation();
              onJoinCall(call);
            }}
            disabled={isUserInThisDevice}
            data-track-category='CALLS'
            data-track-name='JOIN_UPCOMING_CALL'
            className={cn(
              'h-8 shrink-0 rounded-lg px-3.5 py-0 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60',
              isActive
                ? 'bg-status-success text-background '
                : 'border border-border bg-background text-foreground hover:bg-accent',
            )}
          >
            {isUserInThisDevice ? 'Joined' : hasCurrentUserJoined ? 'Switch' : 'Join'}
          </Button>
        )}
        {!isActive && ((canEdit && onEditCall) || (isOwner && onCancelCall)) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant='outline'
                size='icon'
                className='size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground'
                onClick={e => e.stopPropagation()}
                data-track-category='CALLS'
                data-track-name='upcoming-call-more-options'
                aria-label={`More options for ${title}`}
              >
                <ThreeDotsMenuHorizontal className='size-4' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='rounded-xl p-1.5 w-44 shadow-xs'>
              {canEdit && onEditCall && (
                <DropdownMenuItem
                  onClick={e => {
                    e.stopPropagation();
                    onEditCall(call);
                  }}
                  data-track-category='CALLS'
                  data-track-name='EDIT_UPCOMING_CALL'
                  className='flex items-center gap-2 text-sm font-medium rounded-lg'
                >
                  <Pencil className='size-4' strokeWidth={2.2} />
                  Edit Call
                </DropdownMenuItem>
              )}
              {isOwner && onCancelCall && (
                <DropdownMenuItem
                  onClick={e => {
                    e.stopPropagation();
                    onCancelCall(call);
                  }}
                  data-track-category='CALLS'
                  data-track-name='CANCEL_UPCOMING_CALL'
                  className='flex items-center gap-2 text-sm font-medium text-destructive focus:text-destructive rounded-lg'
                >
                  <Trash2 className='size-4' strokeWidth={2.2} />
                  Delete Call
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
