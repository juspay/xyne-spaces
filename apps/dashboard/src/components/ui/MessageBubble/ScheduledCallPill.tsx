import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Calendar, XCircle } from 'lucide-react';
import { PhoneDefault } from '@xyne/icons';
import { useCallJoinOrInitiate } from '../../../hooks/useCallJoinOrInitiate';
import { useAllChannels } from '../../../hooks/useChannels';
import { isDMChannel } from '../../Chat/ChatDirectory/ChatDirectory.utils';
import { cn } from '../../../utils/classNames';
import { PILL_STATUS_LABEL, formatCallWindow, toPillState } from '../../../utils/scheduledCallPill';
import { useQuery as useZeroQuery } from '../../../hooks/useQuery';
import { queries } from '../../../zero/queries';
import type { MessageMetadata, ScheduledCallPillSnapshot } from './MessageBubble.utils';
import './ScheduledCallPill.css';

const ICON_SIZE = 19;

interface ScheduledCallPillProps {
  message: {
    messageId: string;
    metadata: MessageMetadata | null;
  };
  /** The call's public externalId, from the message metadata. */
  callId: string;
}

// Shared card base classes (layout, border, shape, transition).
const CARD_BASE =
  'relative flex items-center gap-3 w-full max-w-[560px] px-[13px] py-[10px] border rounded-[11px] transition-[border-color,box-shadow] duration-150';

export function ScheduledCallPill({ message, callId }: ScheduledCallPillProps): React.JSX.Element {
  const navigate = useNavigate();
  const { joinCall } = useCallJoinOrInitiate();
  const channels = useAllChannels();

  const metadata = message.metadata;
  const call: ScheduledCallPillSnapshot | undefined = metadata?.call;
  // The title is sealed, so the message metadata no longer carries it: it comes from the Call row
  // (Zero decrypts it for the client). Older pills still have it in their metadata.
  const [callRow] = useZeroQuery(queries.callById({ callId: call?.id ?? '' }), !!call?.id);
  const callTitle = callRow?.title ?? call?.title ?? null;

  // The call moved channels. This card is dead and is never updated again.
  if (metadata?.retired === true) {
    const movedToChannel = channels.find(c => c.id === metadata.movedTo);
    const movedToName =
      movedToChannel && !isDMChannel(movedToChannel.scopeType) ? movedToChannel.name : undefined;
    return (
      <div className='xs-cc-scope' data-testid='scheduled-call-pill'>
        <div
          className={cn(
            CARD_BASE,
            'bg-(--cc-bg2) border-(--cc-bd) shadow-none',
            'hover:border-(--cc-t6) hover:shadow-none',
          )}
          aria-disabled='true'
        >
          <span className='shrink-0 inline-flex self-start mt-px text-(--cc-t6)'>
            <XCircle size={ICON_SIZE} strokeWidth={1.8} aria-hidden='true' />
          </span>
          <div className='flex-1 min-w-0 flex flex-col gap-[2px]'>
            <span className='text-[13.5px] font-semibold tracking-[-0.2px] text-(--cc-t4) whitespace-nowrap overflow-hidden text-ellipsis'>
              {callTitle ?? metadata.movedCallTitle ?? 'Scheduled call'}
            </span>
            <span className='flex gap-[5px] font-mono text-[11.5px] text-(--cc-t5) whitespace-nowrap'>
              {movedToName ? `Moved to #${movedToName}` : 'Moved to another channel'}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Pills written before the snapshot was added to the metadata.
  if (!call) {
    return (
      <div className='xs-cc-scope' data-testid='scheduled-call-pill'>
        <div
          className={cn(
            CARD_BASE,
            'bg-(--cc-bg2) border-(--cc-bd) shadow-none',
            'hover:border-(--cc-t6) hover:shadow-none',
          )}
        >
          <span className='shrink-0 inline-flex self-start mt-px text-(--cc-t6)'>
            <Calendar size={ICON_SIZE} strokeWidth={1.6} aria-hidden='true' />
          </span>
          <span className='flex-1 min-w-0 text-[13.5px] font-semibold tracking-[-0.2px] text-(--cc-t4) whitespace-nowrap overflow-hidden text-ellipsis'>
            Scheduled call
          </span>
        </div>
      </div>
    );
  }

  const state = toPillState(call.status);
  const isActive = state === 'ACTIVE';
  const isSettled = state === 'ENDED' || state === 'CANCELLED';
  const isReschedule = state === 'CANCELLED';
  const isOpenSummary = state === 'ENDED';
  const when = formatCallWindow(call.startsAt, call.endsAt);

  // CallHistoryScreen keys ?callId= on the internal id, not externalId.
  const openInCalls = (): void => {
    void navigate(`/calls?callId=${call.id}`);
  };

  const openSummary = (): void => {
    void navigate(`/calls/${callId}/detail`);
  };

  const handleJoin = (): void => {
    joinCall({ callId });
  };

  return (
    <div
      className='xs-cc-scope flex w-full max-w-[560px] flex-col gap-2'
      data-testid='scheduled-call-pill'
    >
      <p className='text-[13.5px] leading-[1.55] text-muted-foreground'>scheduled a call</p>

      <div
        className={cn(
          CARD_BASE,
          isActive
            ? 'bg-(--cc-call-bg) border-(--cc-call-bd) shadow-[0_1px_3px_rgba(20,22,26,0.07)] hover:border-(--cc-call-bd) hover:shadow-[0_1px_3px_rgba(20,22,26,0.07)]'
            : isSettled
              ? 'bg-(--cc-bg2) border-(--cc-bd) shadow-none hover:border-(--cc-t6) hover:shadow-none'
              : 'bg-(--cc-bg) border-(--cc-bd) shadow-[0_1px_3px_rgba(20,22,26,0.07)] hover:border-(--cc-t6) hover:shadow-[0_5px_18px_rgba(0,0,0,0.06)]',
        )}
      >
        {isActive ? (
          <span
            className='shrink-0 self-start mt-[7px] w-[7px] h-[7px] rounded-full bg-(--cc-call)'
            aria-hidden='true'
          />
        ) : (
          <span
            className={cn(
              'shrink-0 inline-flex self-start mt-px',
              state === 'ENDED' && 'text-(--cc-t5)',
              state === 'CANCELLED' && 'text-(--cc-t6)',
              state === 'SCHEDULED' && 'text-(--cc-t4)',
            )}
          >
            {state === 'ENDED' ? <PhoneDefault size={ICON_SIZE} aria-hidden='true' /> : null}
            {state === 'CANCELLED' ? (
              <XCircle size={ICON_SIZE} strokeWidth={1.8} aria-hidden='true' />
            ) : null}
            {state === 'SCHEDULED' ? (
              <Calendar size={ICON_SIZE} strokeWidth={1.6} aria-hidden='true' />
            ) : null}
          </span>
        )}

        <div className='flex-1 min-w-0 flex flex-col gap-[2px]'>
          <span
            className={cn(
              'text-[13.5px] font-semibold tracking-[-0.2px] whitespace-nowrap overflow-hidden text-ellipsis',
              state === 'ENDED'
                ? 'text-(--cc-t2)'
                : state === 'CANCELLED'
                  ? 'text-(--cc-t4)'
                  : 'text-(--cc-t1)',
            )}
          >
            {callTitle ?? 'Scheduled Call'}
          </span>

          <span
            className={cn(
              'flex gap-[5px] font-mono text-[11.5px] whitespace-nowrap',
              state === 'CANCELLED' ? 'text-(--cc-t5)' : 'text-(--cc-t4)',
            )}
          >
            <span className={cn(isActive && 'text-(--cc-call-text)')}>
              {PILL_STATUS_LABEL[state]} ·
            </span>
            {when && <span className={cn(state === 'CANCELLED' && 'line-through')}>{when}</span>}
          </span>
        </div>

        <button
          type='button'
          onClick={isReschedule ? openInCalls : isOpenSummary ? openSummary : handleJoin}
          className={cn(
            'shrink-0 inline-flex items-center justify-center gap-2 h-[30px] px-[13px]',
            'border rounded-md text-[13px] font-semibold tracking-[-0.1px] cursor-pointer whitespace-nowrap',
            'transition-[background,border-color,opacity] duration-120',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--cc-call)',
            isActive
              ? 'bg-(--cc-call) text-white border-transparent hover:bg-(--cc-call-hover)'
              : 'bg-(--cc-bg) text-(--cc-t1) border-(--cc-bd) hover:border-(--cc-t1) hover:bg-(--cc-bg2)',
          )}
          data-track-category='CALLS'
          data-track-name={
            isReschedule
              ? 'RESCHEDULE_CALL_FROM_CHANNEL_PILL'
              : isOpenSummary
                ? 'OPEN_CALL_SUMMARY_FROM_CHANNEL_PILL'
                : 'JOIN_CALL_FROM_CHANNEL_PILL'
          }
          data-track-metadata={JSON.stringify({ callId, callStatus: call.status })}
          data-testid='scheduled-call-pill-button'
        >
          {isReschedule ? 'Reschedule' : isOpenSummary ? 'Open summary' : 'Join'}
        </button>
      </div>
    </div>
  );
}

export default ScheduledCallPill;
