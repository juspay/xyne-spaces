import React, { useState } from 'react';
import { Spinner, TicketToken } from '@xyne/icons';
import { TicketAssignee, TicketLineCard, TicketStatusPriority } from './TicketLineCard';
import type { FlowAction, FlowComponent, TicketProps } from '@xyne/shared';
import { useFlow } from '../FlowContext';
import { useNavigate } from '../../../hooks/useWorkspaceNavigate';
import { useOpenTicketCard } from '../../../hooks/useOpenTicketCard';
import {
  CARD_PRIMARY_BUTTON,
  CARD_SECONDARY_BUTTON,
  CardActions,
  CardFooter,
  CardHeader,
  CardShell,
  StatusChip,
} from './cardPrimitives';

const CALENDAR_GREEN = '#4F9E7F';

function formatEta(eta: string): string | null {
  const parsed = new Date(eta);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

const CalendarGlyph: React.FC = () => (
  <svg viewBox='0 0 24 24' className='size-4 shrink-0' fill='none' aria-hidden='true'>
    <path
      d='M8 2.4v3.2M16 2.4v3.2'
      stroke={CALENDAR_GREEN}
      strokeWidth='2.6'
      strokeLinecap='round'
    />
    <rect x='2.5' y='4' width='19' height='17.6' rx='5.5' fill={CALENDAR_GREEN} />
    <rect x='2.5' y='9.4' width='19' height='2.2' fill='#fff' />
  </svg>
);

export const TicketNode: React.FC<{ node: FlowComponent; children?: React.ReactNode }> = ({
  node,
}) => {
  const props = node.props as TicketProps | undefined;
  const { executeAction, isSubmitting, messageContext } = useFlow();
  const navigate = useNavigate();
  const openTicketCard = useOpenTicketCard('thread', messageContext?.channelId);
  const [pending, setPending] = useState<string | null>(null);

  if (!props?.title) return null;

  const proposed = props.phase === 'proposed';

  const eta = props.eta ? formatEta(props.eta) : null;

  const run = (action: TicketProps['approveAction'], key: string): void => {
    if (!action) return;
    setPending(key);
    void executeAction(action as FlowAction).finally(() => setPending(null));
  };

  const details = (
    <span className='flex flex-wrap items-center gap-x-4 gap-y-1 whitespace-nowrap text-[13px] leading-5 text-muted-foreground'>
      <TicketStatusPriority status={props.status} priority={props.priority} />
      {eta && (
        <span className='flex items-center gap-1.5 tabular-nums'>
          <CalendarGlyph />
          {eta}
        </span>
      )}
      <TicketAssignee assigneeId={props.assigneeId} />
    </span>
  );

  if (!proposed) {
    const ticketId = props.ticketId;
    const ticketChannelId = props.channelId ?? messageContext?.channelId;
    const ticketConversationId = props.conversationId;
    const ticketUrl = props.url;
    const openTicket =
      ticketId && ticketChannelId && ticketConversationId
        ? (e: React.MouseEvent | KeyboardEvent): void =>
            openTicketCard(
              { id: ticketId, channelId: ticketChannelId, conversationId: ticketConversationId },
              e,
            )
        : ticketUrl
          ? (): void => {
              void navigate(ticketUrl);
            }
          : null;
    return (
      <TicketLineCard
        ticketId={ticketId}
        xyneId={props.xyneId}
        title={props.title}
        status={props.status}
        priority={props.priority}
        assigneeId={props.assigneeId}
        chip={<StatusChip label='Created' />}
        onOpen={openTicket ?? undefined}
        style={node.style}
      />
    );
  }

  const hasActions = Boolean(
    props.approveAction || props.approveContinueAction || props.declineAction,
  );

  return (
    <CardShell style={node.style} className='@container'>
      <CardHeader
        className='px-4 py-2.5'
        icon={<TicketToken size={16} />}
        title={
          <>
            {props.xyneId && (
              <span className='font-normal text-muted-foreground'>{props.xyneId} </span>
            )}
            {props.title}
          </>
        }
        meta={<StatusChip label='Draft' tone='muted' />}
        actions={<span className='hidden @min-[36rem]:flex'>{details}</span>}
      />
      <div className='-mt-1 px-4 pb-3 @min-[36rem]:hidden'>{details}</div>

      {hasActions && (
        <CardFooter>
          <CardActions>
            {props.declineAction && (
              <button
                type='button'
                className={CARD_SECONDARY_BUTTON}
                disabled={isSubmitting}
                onClick={() => run(props.declineAction, 'decline')}
                data-track-category='TICKET_ARTIFACT'
                data-track-name='DECLINE_TICKET'
              >
                {pending === 'decline' && <Spinner size={14} className='animate-spin' />}
                Decline
              </button>
            )}
            {props.approveAction && (
              <button
                type='button'
                className={
                  props.approveContinueAction ? CARD_SECONDARY_BUTTON : CARD_PRIMARY_BUTTON
                }
                disabled={isSubmitting}
                onClick={() => run(props.approveAction, 'approve')}
                data-track-category='TICKET_ARTIFACT'
                data-track-name='APPROVE_TICKET'
              >
                {pending === 'approve' && <Spinner size={14} className='animate-spin' />}
                Approve
              </button>
            )}
            {props.approveContinueAction && (
              <button
                type='button'
                className={CARD_PRIMARY_BUTTON}
                disabled={isSubmitting}
                onClick={() => run(props.approveContinueAction, 'approve-continue')}
                data-track-category='TICKET_ARTIFACT'
                data-track-name='APPROVE_TICKET_AND_CONTINUE'
              >
                {pending === 'approve-continue' && <Spinner size={14} className='animate-spin' />}
                Accept &amp; start task
              </button>
            )}
          </CardActions>
        </CardFooter>
      )}
    </CardShell>
  );
};
