import React from 'react';
import {
  ArrowUpRight,
  CircleCheck,
  CircleDashed,
  CircleDotDashed,
  CirclePause,
  CircleSlash,
  User,
} from 'lucide-react';
import { TicketToken } from '@xyne/icons';
import type { TicketPriority, TicketStatusV2 } from '@xyne/shared';
import Avatar from '../../ui/Avatar/Avatar';
import Tooltip from '../../ui/Tooltip';
import { getPriorityIcon } from '../../Tickets/TicketCard/TicketCard.utils';
import { cn } from '../../../utils/classNames';
import { CardHeader, CardShell } from './cardPrimitives';

const ACCENT = '#EB5F3A';

type TicketStatusKey = `${TicketStatusV2}`;
type TicketPriorityKey = `${TicketPriority}`;

const STATUS_META: Record<
  TicketStatusKey,
  { label: string; icon: React.ElementType; className?: string; color?: string }
> = {
  TODO: { label: 'Todo', icon: CircleDashed, color: ACCENT },
  STARTED: { label: 'In progress', icon: CircleDotDashed, className: 'text-blue-500' },
  PAUSED: { label: 'Paused', icon: CirclePause, className: 'text-teal-500' },
  CANCELLED: { label: 'Cancelled', icon: CircleSlash, className: 'text-destructive' },
  COMPLETED: { label: 'Completed', icon: CircleCheck, className: 'text-green-600' },
};

const PRIORITY_LABEL: Record<TicketPriorityKey, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  CRITICAL: 'Critical',
};

const statusMeta = (
  status: string | null | undefined,
): (typeof STATUS_META)[TicketStatusKey] | null =>
  status && status in STATUS_META ? STATUS_META[status as TicketStatusKey] : null;

const priorityLabel = (priority: string | null | undefined): string | null =>
  priority && priority in PRIORITY_LABEL ? PRIORITY_LABEL[priority as TicketPriorityKey] : null;

export const TicketStatusPriority: React.FC<{
  status?: string | null | undefined;
  priority?: string | null | undefined;
}> = ({ status, priority }) => {
  const meta = statusMeta(status);
  const label = priorityLabel(priority);
  if (!meta && !label) return null;
  const StatusIcon = meta?.icon;
  return (
    <span className='flex items-center gap-x-4 whitespace-nowrap text-[13px] leading-5 text-muted-foreground'>
      {meta && StatusIcon && (
        <span className='flex items-center gap-1.5'>
          <StatusIcon
            className={cn('size-3.5 shrink-0', meta.className)}
            {...(meta.color ? { color: meta.color } : {})}
            strokeWidth={2}
          />
          {meta.label}
        </span>
      )}
      {label && (
        <span className='flex items-center gap-1.5'>
          {getPriorityIcon(priority as TicketPriority)}
          {label}
        </span>
      )}
    </span>
  );
};

export const TicketAssignee: React.FC<{ assigneeId?: string | null | undefined }> = ({
  assigneeId,
}) =>
  assigneeId ? (
    <Avatar userId={assigneeId} size='xs' showActiveStatus={false} />
  ) : (
    <Tooltip content='Unassigned'>
      <span className='flex size-5 items-center justify-center rounded-full border border-dashed border-muted-foreground'>
        <User className='size-3 text-muted-foreground' strokeWidth={1.5} />
      </span>
    </Tooltip>
  );

export interface TicketLineCardProps {
  ticketId?: string | null | undefined;
  xyneId?: string | null | undefined;
  title: string;
  status?: string | null | undefined;
  priority?: string | null | undefined;
  assigneeId?: string | null | undefined;
  chip?: React.ReactNode;
  onOpen?: ((e: React.MouseEvent | KeyboardEvent) => void) | undefined;
  style?: React.CSSProperties | undefined;
  trackCategory?: string;
  trackName?: string;
}

export const TicketLineCard: React.FC<TicketLineCardProps> = ({
  ticketId,
  xyneId,
  title,
  status,
  priority,
  assigneeId,
  chip,
  onOpen,
  style,
  trackCategory = 'TICKET_ARTIFACT',
  trackName = 'OPEN_TICKET',
}) => {
  const header = (
    <CardHeader
      className='px-4 py-2.5'
      icon={<TicketToken size={16} />}
      title={
        <>
          {xyneId && <span className='font-normal text-muted-foreground'>{xyneId} </span>}
          {title}
        </>
      }
      meta={chip}
      actions={
        <>
          <span className='hidden @min-[36rem]:flex'>
            <TicketStatusPriority status={status} priority={priority} />
          </span>
          <span className='ml-4 flex items-center'>
            <TicketAssignee assigneeId={assigneeId} />
          </span>
          {onOpen && (
            <ArrowUpRight
              size={16}
              aria-hidden='true'
              className='ml-2 shrink-0 text-muted-foreground transition-colors group-hover/ticket:text-foreground'
            />
          )}
        </>
      }
    />
  );

  const details = (statusMeta(status) || priorityLabel(priority)) && (
    <div className='-mt-1.5 pb-2.5 pl-10 pr-4 @min-[36rem]:hidden'>
      <TicketStatusPriority status={status} priority={priority} />
    </div>
  );

  const body = (
    <>
      {header}
      {details}
    </>
  );

  return (
    <CardShell
      style={style}
      className='@container'
      testId={ticketId ? `ticket-card-${ticketId}` : undefined}
    >
      {onOpen ? (
        <div
          role='button'
          tabIndex={0}
          aria-label={`Open ticket ${xyneId ?? title}`}
          className='group/ticket cursor-pointer rounded-xl outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'
          onClick={onOpen}
          onKeyDown={e => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            onOpen(e.nativeEvent);
          }}
          data-track-category={trackCategory}
          data-track-name={trackName}
        >
          {body}
        </div>
      ) : (
        body
      )}
    </CardShell>
  );
};
