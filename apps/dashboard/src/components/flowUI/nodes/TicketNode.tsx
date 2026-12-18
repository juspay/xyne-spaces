import React, { useEffect, useRef, useState } from 'react';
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
const CORNER_RADIUS = 12;
const NOTCH_RADIUS = 8;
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

function outlinePath(w: number, h: number, notchY: number): string {
  const inset = 0.75;
  const left = inset;
  const top = inset;
  const right = w - inset;
  const bottom = h - inset;
  const mid = notchY;
  const r = CORNER_RADIUS;
  const n = NOTCH_RADIUS;
  return [
    `M ${left + r} ${top}`,
    `H ${right - r}`,
    `A ${r} ${r} 0 0 1 ${right} ${top + r}`,
    `V ${mid - n}`,
    `A ${n} ${n} 0 0 0 ${right} ${mid + n}`,
    `V ${bottom - r}`,
    `A ${r} ${r} 0 0 1 ${right - r} ${bottom}`,
    `H ${left + r}`,
    `A ${r} ${r} 0 0 1 ${left} ${bottom - r}`,
    `V ${mid + n}`,
    `A ${n} ${n} 0 0 0 ${left} ${mid - n}`,
    `V ${top + r}`,
    `A ${r} ${r} 0 0 1 ${left + r} ${top}`,
    'Z',
  ].join(' ');
}

const DashedTicketOutline: React.FC<{ stubRef: React.RefObject<HTMLDivElement | null> }> = ({
  stubRef,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number; stubTop: number | null }>({
    w: 0,
    h: 0,
    stubTop: null,
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = (): void =>
      setBox({
        w: el.offsetWidth,
        h: el.offsetHeight,
        stubTop: stubRef.current ? stubRef.current.offsetTop : null,
      });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (stubRef.current) observer.observe(stubRef.current);
    return (): void => observer.disconnect();
  }, [stubRef]);

  const notchY = box.stubTop ?? box.h / 2;

  return (
    <div ref={ref} className='pointer-events-none absolute inset-0' aria-hidden='true'>
      {box.w > 0 && (
        <svg
          className='text-muted-foreground/45'
          width={box.w}
          height={box.h}
          viewBox={`0 0 ${box.w} ${box.h}`}
          fill='none'
        >
          <path
            d={outlinePath(box.w, box.h, notchY)}
            stroke='currentColor'
            strokeWidth={1.5}
            strokeDasharray='4 4'
          />
          {box.stubTop !== null && (
            <path
              d={`M ${NOTCH_RADIUS + 4} ${notchY} H ${box.w - NOTCH_RADIUS - 4}`}
              stroke='currentColor'
              strokeWidth={1}
              strokeDasharray='4 4'
            />
          )}
        </svg>
      )}
    </div>
  );
};

export const TicketNode: React.FC<{ node: FlowComponent; children?: React.ReactNode }> = ({
  node,
}) => {
  const props = node.props as TicketProps | undefined;
  const { executeAction, isSubmitting } = useFlow();
  const navigate = useNavigate();
  const [pending, setPending] = useState<string | null>(null);
  const stubRef = useRef<HTMLDivElement>(null);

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
    <CardShell style={node.style} className='relative border-transparent'>
      <DashedTicketOutline stubRef={stubRef} />
      <CardHeader
        className='px-4 py-2.5'
        icon={<NotebookText size={16} strokeWidth={1.75} />}
        title={props.xyneId ?? 'New ticket'}
        meta={<StatusChip label='Draft' tone='muted' />}
        actions={details}
      />
      <p className='px-4 pb-3 text-sm leading-5 text-foreground/90'>{props.title}</p>

      {hasActions && (
        <div ref={stubRef}>
          <CardFooter className='border-t-0'>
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
        </div>
      )}
    </CardShell>
  );
};
