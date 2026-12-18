import React, { useState } from 'react';
import {
  CircleCheck,
  CircleDashed,
  CircleDotDashed,
  CirclePause,
  CircleSlash,
  NotebookText,
  User,
} from 'lucide-react';
import { Spinner } from '@xyne/icons';
import type { FlowAction, FlowComponent, TicketProps } from '@xyne/shared';
import { TicketPriority, TicketStatusV2 } from '@xyne/shared';
import { useFlow } from '../FlowContext';
import Avatar from '../../ui/Avatar/Avatar';
import Tooltip from '../../ui/Tooltip';
import { getPriorityIcon } from '../../Tickets/TicketCard/TicketCard.utils';
import { TicketCardV2 } from '../../Tickets/TicketCardV2/TicketCardV2';
import { useNavigate } from '../../../hooks/useWorkspaceNavigate';
import { cn } from '../../../utils/classNames';
import {
  CARD_PRIMARY_BUTTON,
  CARD_SECONDARY_BUTTON,
  CardActions,
  CardFooter,
  CardHeader,
  CardShell,
  StatusChip,
} from './cardPrimitives';

const ACCENT = '#EB5F3A';
const CALENDAR_GREEN = '#4F9E7F';

const STATUS_META: Record<
  TicketProps['status'],
  { label: string; icon: React.ElementType; className?: string; color?: string }
> = {
  TODO: { label: 'Todo', icon: CircleDashed, color: ACCENT },
  STARTED: { label: 'Started', icon: CircleDotDashed, className: 'text-blue-500' },
  PAUSED: { label: 'Paused', icon: CirclePause, className: 'text-teal-500' },
  CANCELLED: { label: 'Cancelled', icon: CircleSlash, className: 'text-destructive' },
  COMPLETED: { label: 'Completed', icon: CircleCheck, className: 'text-green-600' },
};

const PRIORITY_LABEL: Record<TicketProps['priority'], string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  CRITICAL: 'Critical',
};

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
  const { executeAction, isSubmitting } = useFlow();
  const navigate = useNavigate();
  const [pending, setPending] = useState<string | null>(null);

  if (!props?.title) return null;

  const proposed = props.phase === 'proposed';

  if (!proposed) {
    const etaMs = props.eta ? Date.parse(props.eta) : Number.NaN;
    const ticketUrl = props.url;
    return (
      <section className='flow-artifact-wide flex w-full flex-col'>
        <TicketCardV2
          isConversation
          ticket={{
            id: props.ticketId ?? props.xyneId ?? '',
            xyneId: props.xyneId ?? null,
            title: props.title,
            statusV2: props.status as TicketStatusV2,
            priority: props.priority as TicketPriority,
            stageName: props.stageName ?? null,
            assignedTo: props.assigneeId ?? null,
            eta: Number.isNaN(etaMs) ? null : etaMs,
            channelId: props.channelId ?? null,
            conversationId: props.conversationId ?? null,
          }}
          {...(ticketUrl
            ? {
                onClick: (): void => {
                  void navigate(ticketUrl);
                },
              }
            : {})}
        />
      </section>
    );
  }

  const status = STATUS_META[props.status];
  const StatusIcon = status.icon;
  const eta = props.eta ? formatEta(props.eta) : null;

  const run = (action: TicketProps['approveAction'], key: string): void => {
    if (!action) return;
    setPending(key);
    void executeAction(action as FlowAction).finally(() => setPending(null));
  };

  const details = (
    <span className='flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] leading-5 text-muted-foreground'>
      <span className='flex items-center gap-1.5'>
        <StatusIcon
          className={cn('size-3.5 shrink-0', status.className)}
          {...(status.color ? { color: status.color } : {})}
          strokeWidth={2}
        />
        {status.label}
      </span>
      <span className='flex items-center gap-1.5'>
        {getPriorityIcon(props.priority as TicketPriority)}
        {PRIORITY_LABEL[props.priority]}
      </span>
      {eta && (
        <span className='flex items-center gap-1.5 tabular-nums'>
          <CalendarGlyph />
          {eta}
        </span>
      )}
      {props.assigneeId ? (
        <Avatar userId={props.assigneeId} size='xs' showActiveStatus={false} />
      ) : (
        <Tooltip content='Unassigned'>
          <span className='flex size-5 items-center justify-center rounded-full border border-dashed border-muted-foreground'>
            <User className='size-3 text-muted-foreground' strokeWidth={1.5} />
          </span>
        </Tooltip>
      )}
    </span>
  );

  const hasActions = Boolean(
    props.approveAction || props.approveContinueAction || props.declineAction,
  );

  return (
    <CardShell style={node.style}>
      <CardHeader
        className='px-4 py-2.5'
        icon={<NotebookText size={16} strokeWidth={1.75} />}
        title={props.xyneId ?? 'New ticket'}
        meta={<StatusChip label='Draft' tone='muted' />}
        actions={details}
      />
      <p className='px-4 pb-3 text-sm leading-5 text-foreground/90'>{props.title}</p>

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
                className={CARD_PRIMARY_BUTTON}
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
