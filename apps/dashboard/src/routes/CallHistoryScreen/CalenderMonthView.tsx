import { ReactElement, useState } from 'react';
import * as PopoverPrimitive from '../../components/ui/Popover/PopoverParts';
import { X } from 'lucide-react';
import { CallStatus, MeetingStatus } from '@xyne/shared';
import { Call, isGoogleCalendarCall, isMicrosoftCalendarCall } from './callHistoryItem.utils';
import { GoogleCalendarIcon, MicrosoftIcon } from './CalendarIcons';
import { cn } from '../../utils/classNames';
import CalendarCallPopup from './CalendarCallPopup';
import {
  POPOVER_CONTENT_CLASS,
  DAY_NAMES,
  isSameDay,
  formatTime,
  getCurrentUserMeetingStatus,
  getCallPillVariant,
  hasCallEnded,
  isCallJoinableNow,
  HATCH_BACKGROUND,
} from './CalenderViewUtils';
import { usePlatform } from '../../hooks/usePlatform';
import type { OtherUserCalls, OtherUserBusySlot } from '../../hooks/useOtherUserCalls';
import { Popover } from '../../components/ui/Popover/Popover';
import { OtherUserCallDetails } from './OtherUserCallDetails';
import { Button } from '@/components/ui/Button';

/** Start – end for a month row, in the calendar's usual h:mm format; start alone without an end. */
function formatMonthTimeRange(
  startsAt: string | number | null | undefined,
  endsAt: string | number | null | undefined,
): string {
  const start = formatTime(startsAt);
  const end = formatTime(endsAt);
  return start && end ? `${start} - ${end}` : start;
}

/** Popover key for another user's slot; the `other-` prefix keeps it apart from own call ids. */
const otherSlotPopoverId = (slot: OtherUserBusySlot): string =>
  `other-${slot.userId}-${slot.id ?? slot.startsAt}`;

function MonthOtherUserEventRow({
  color,
  slot,
  userName,
  variant = 'cell',
  open,
  onOpenChange,
}: {
  color: string;
  slot: OtherUserBusySlot;
  userName: string;
  variant?: 'cell' | 'overflow';
  // Controlled by the view, so its open-popover guard stops the closing click creating a call.
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const { title, startsAt, endsAt } = slot;
  // A public calendar's slot carries a title and opens its details; a busy slot doesn't.
  const showsDetails = title !== undefined;

  // The colour is per person and only known at runtime, so it has to be an inline
  // style — Tailwind can't generate a class for it.
  const row =
    variant === 'overflow' ? (
      <div
        className={cn(
          'flex items-center gap-2 w-full px-4 py-2 text-left',
          showsDetails && 'cursor-pointer hover:bg-muted/50 transition-colors',
        )}
      >
        <div className='w-0.5 h-8 rounded-full shrink-0' style={{ backgroundColor: color }} />
        <div className='flex min-w-0 flex-1 flex-col'>
          <span className='truncate text-sm font-medium text-foreground'>{title ?? 'Busy'}</span>
          <span className='truncate text-xs text-muted-foreground'>{userName}</span>
        </div>
        {startsAt && (
          <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>
            {formatMonthTimeRange(startsAt, endsAt)}
          </span>
        )}
      </div>
    ) : (
      <div
        title={`${userName} · ${title ?? 'Busy'}`}
        className={cn(
          'flex shrink-0 items-center gap-1 text-left w-full px-1 py-0.5 rounded',
          showsDetails && 'cursor-pointer',
        )}
        style={{ backgroundColor: `${color}1a` }}
      >
        <div className='w-0.5 h-3.5 rounded-full shrink-0' style={{ backgroundColor: color }} />
        <span className='truncate flex-1 min-w-0 leading-tight text-foreground text-xs font-medium'>
          {title ?? 'Busy'}
        </span>
        {startsAt && (
          <span className='shrink-0 tabular-nums text-muted-foreground text-xs opacity-70 max-sm:hidden'>
            {formatMonthTimeRange(startsAt, endsAt)}
          </span>
        )}
      </div>
    );

  if (!showsDetails) return row;

  return (
    <Popover
      trigger={
        <button
          type='button'
          // Keep the click off the day cell, which would start a new call on that day.
          onClick={e => e.stopPropagation()}
          data-track-category='CALENDAR'
          data-track-name='calendar-month-other-user-call'
          className='w-full focus:outline-hidden'
        >
          {row}
        </button>
      }
      side='right'
      align='start'
      sideOffset={8}
      collisionPadding={8}
      open={open}
      onOpenChange={onOpenChange}
    >
      <OtherUserCallDetails details={slot} />
    </Popover>
  );
}

interface CalendarMonthViewProps {
  calls: Call[];
  currentMonth: Date;
  currentUserId?: string | undefined;
  onCallClick: (call: Call) => void;
  onGotoMessage: (call: Call) => void;
  onDownloadTranscript: (call: Call) => void;
  onEditClick?: (call: Call) => void;
  onDeleteClick?: (call: Call) => void;
  onHideClick?: (call: Call, options?: { isSeries?: boolean }) => void;
  onCreateCall?: (date: Date) => void;
  otherUsersCalls?: OtherUserCalls[];
  initialOpenCallId?: string | null;
}

const DAYS_OF_WEEK = DAY_NAMES;
const MAX_EVENTS_PER_CELL = 4;

function formatDayLabel(date: Date): string {
  return `${DAY_NAMES[date.getDay()]} ${date.getDate()}`;
}

function buildCalendarWeeks(year: number, month: number): (Date | null)[][] {
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const days: (Date | null)[] = [];

  for (let i = 0; i < firstDay.getDay(); i++) days.push(null);
  for (let d = 1; d <= lastDay.getDate(); d++) days.push(new Date(year, month, d));
  while (days.length % 7 !== 0) days.push(null);

  const weeks: (Date | null)[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

const CalendarMonthView = ({
  calls,
  currentMonth,
  currentUserId,
  onCallClick,
  onGotoMessage,
  onDownloadTranscript,
  onEditClick,
  onDeleteClick,
  onHideClick,
  onCreateCall,
  otherUsersCalls = [],
  initialOpenCallId,
}: CalendarMonthViewProps): ReactElement => {
  const { isMobile } = usePlatform();

  const today = new Date();
  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const weeks = buildCalendarWeeks(year, month);

  const [openCallId, setOpenCallId] = useState<string | null>(initialOpenCallId ?? null);
  const [openOverflowDay, setOpenOverflowDay] = useState<string | null>(null);
  const [openOverflowCallId, setOpenOverflowCallId] = useState<string | null>(null);

  type OwnEvent = { kind: 'own'; call: Call; startsAt: number };
  type OtherEvent = {
    kind: 'other';
    slot: { startsAt: number; endsAt: number | null; title?: string };
    color: string;
    userName: string;
    startsAt: number;
  };
  type DayEvent = OwnEvent | OtherEvent;

  // Group own calls by day
  const callsByDay = new Map<number, Call[]>();
  calls.forEach(call => {
    if (!call.startsAt) return;
    const d = new Date(call.startsAt);
    if (d.getFullYear() !== year || d.getMonth() !== month) return;
    const day = d.getDate();
    if (!callsByDay.has(day)) callsByDay.set(day, []);
    callsByDay.get(day)!.push(call);
  });

  // Build merged sorted event list per day
  const eventsByDay = new Map<number, DayEvent[]>();
  for (let d = 1; d <= new Date(year, month + 1, 0).getDate(); d++) {
    const own: OwnEvent[] = (callsByDay.get(d) ?? []).map(call => ({
      kind: 'own',
      call,
      startsAt:
        typeof call.startsAt === 'number' ? call.startsAt : new Date(call.startsAt ?? 0).getTime(),
    }));
    const others: OtherEvent[] = [];
    otherUsersCalls.forEach(({ user, color, calls: uc }) => {
      uc.forEach(slot => {
        if (!slot.startsAt) return;
        const sd = new Date(slot.startsAt);
        if (sd.getFullYear() === year && sd.getMonth() === month && sd.getDate() === d) {
          others.push({
            kind: 'other',
            slot,
            color,
            userName: user.name ?? user.email ?? 'Someone',
            startsAt: slot.startsAt,
          });
        }
      });
    });
    const merged = [...own, ...others].sort((a, b) => a.startsAt - b.startsAt);
    eventsByDay.set(d, merged);
  }

  return (
    <div className='w-full h-full flex flex-col border border-border overflow-hidden'>
      {/* Day-of-week header */}
      <div className='grid grid-cols-7 bg-muted/20 border-b border-border shrink-0'>
        {DAYS_OF_WEEK.map(day => (
          <div
            key={day}
            className='py-2.5 text-center text-xs font-medium text-muted-foreground uppercase tracking-wider border-r last:border-r-0 border-border'
          >
            {day}
          </div>
        ))}
      </div>

      {/* Weeks */}
      <div
        className='flex-1 min-h-0 grid'
        style={{ gridTemplateRows: `repeat(${weeks.length}, minmax(0, 1fr))` }}
      >
        {weeks.map((week, wi) => (
          <div key={wi} className='grid grid-cols-7 min-h-0 border-b last:border-b-0 border-border'>
            {week.map((day, di) => {
              const isToday = day ? isSameDay(day, today) : false;
              const dayEvents = day ? (eventsByDay.get(day.getDate()) ?? []) : [];
              // My own calls take the cell's few rows first, so other people's slots
              // can't push them into "+N more".
              const visible = [
                ...dayEvents.filter(event => event.kind === 'own'),
                ...dayEvents.filter(event => event.kind === 'other'),
              ].slice(0, MAX_EVENTS_PER_CELL);
              const overflow = dayEvents.length - visible.length;
              const dayKey = day ? `${year}-${month}-${day.getDate()}` : null;

              return (
                <div
                  key={di}
                  role={day && onCreateCall ? 'gridcell' : undefined}
                  tabIndex={day && onCreateCall ? 0 : undefined}
                  className={cn(
                    'border-r last:border-r-0 border-border p-1.5 max-sm:p-0.5 min-h-0 flex flex-col overflow-hidden',
                    !day && 'bg-muted/10',
                    day && onCreateCall && 'cursor-pointer',
                  )}
                  onClick={
                    day && onCreateCall
                      ? () => {
                          if (openCallId ?? openOverflowDay) return;
                          onCreateCall(day);
                        }
                      : undefined
                  }
                  onKeyDown={
                    day && onCreateCall
                      ? e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            if (openCallId ?? openOverflowDay) return;
                            onCreateCall(day);
                          }
                        }
                      : undefined
                  }
                  data-track-category={day && onCreateCall ? 'Calls' : undefined}
                  data-track-name={day && onCreateCall ? 'calendar-month-cell-create' : undefined}
                >
                  {day && (
                    <>
                      <div className='flex flex-col gap-0.5 flex-1 min-h-0 overflow-hidden'>
                        {visible.map((event, ei) => {
                          if (event.kind === 'other') {
                            return (
                              <MonthOtherUserEventRow
                                key={`other-${event.startsAt}-${ei}`}
                                color={event.color}
                                slot={event.slot}
                                userName={event.userName}
                                open={openCallId === otherSlotPopoverId(event.slot)}
                                onOpenChange={open =>
                                  setOpenCallId(open ? otherSlotPopoverId(event.slot) : null)
                                }
                              />
                            );
                          }

                          const { call } = event;
                          const variant = getCallPillVariant(call, currentUserId, today);
                          const isDeclined = variant === 'declined';
                          const isMaybe =
                            getCurrentUserMeetingStatus(call, currentUserId) ===
                            MeetingStatus.MAYBE;
                          const joinable = isCallJoinableNow(call, today);

                          return (
                            <PopoverPrimitive.Root
                              key={call.id}
                              open={openCallId === call.id}
                              onOpenChange={open => setOpenCallId(open ? call.id : null)}
                            >
                              <PopoverPrimitive.Trigger asChild>
                                <button
                                  onClick={e => e.stopPropagation()}
                                  data-track-category='CALLS'
                                  data-track-name='calendar-month-call-pill'
                                  className={cn(
                                    'relative flex items-center max-sm:items-start gap-1 max-sm:gap-0.5 text-left w-full px-1 max-sm:px-0.5 py-0.5 max-sm:py-px rounded transition-colors cursor-pointer focus:outline-hidden',
                                    variant === 'past'
                                      ? 'bg-muted/50 text-muted-foreground'
                                      : variant === 'declined'
                                        ? 'bg-transparent text-muted-foreground'
                                        : variant === 'highlighted'
                                          ? 'bg-primary text-primary-foreground'
                                          : 'bg-primary/10 text-foreground',
                                    variant === 'highlighted' &&
                                      hasCallEnded(call, today) &&
                                      'opacity-60 hover:opacity-90',
                                  )}
                                >
                                  {isMaybe && variant !== 'past' && (
                                    <div className='pointer-events-none absolute inset-0 overflow-hidden'>
                                      <div
                                        className='absolute inset-0 text-primary'
                                        style={{ backgroundImage: HATCH_BACKGROUND }}
                                      />
                                    </div>
                                  )}
                                  <div
                                    className={cn(
                                      'w-0.5 h-3.5 rounded-full shrink-0 max-sm:mt-0.5 max-sm:hidden',
                                      variant === 'past' || variant === 'declined'
                                        ? 'bg-muted-foreground/50'
                                        : variant === 'highlighted'
                                          ? 'bg-primary-foreground'
                                          : 'bg-primary',
                                    )}
                                  />
                                  <div className='flex min-w-0 flex-1 items-baseline max-sm:flex-col max-sm:items-stretch gap-1 max-sm:gap-0'>
                                    <span
                                      className={cn(
                                        'truncate min-w-0 leading-tight max-sm:w-full text-xs font-medium',
                                        isDeclined && 'line-through',
                                      )}
                                      style={{ fontSize: isMobile ? '8px' : undefined }}
                                    >
                                      {joinable && (
                                        <span
                                          className='mr-1 inline-block size-1.5 rounded-full bg-status-success motion-safe:animate-pulse align-middle'
                                          aria-hidden='true'
                                        />
                                      )}
                                      {isGoogleCalendarCall(call) && (
                                        <span className='inline-block mr-0.5 mb-px'>
                                          <GoogleCalendarIcon size={isMobile ? 8 : 14} />
                                        </span>
                                      )}
                                      {isMicrosoftCalendarCall(call) && (
                                        <span className='inline-block mr-0.5 mb-px'>
                                          <MicrosoftIcon size={isMobile ? 8 : 14} />
                                        </span>
                                      )}
                                      {call.title ?? 'Call'}
                                    </span>
                                    {!isMobile && call.startsAt && (
                                      <span
                                        className={cn(
                                          'shrink-0 tabular-nums text-xs opacity-70',
                                          variant === 'highlighted'
                                            ? 'text-primary-foreground'
                                            : 'text-muted-foreground',
                                          isDeclined && 'line-through',
                                        )}
                                      >
                                        {formatMonthTimeRange(call.startsAt, call.endsAt)}
                                      </span>
                                    )}
                                  </div>
                                </button>
                              </PopoverPrimitive.Trigger>
                              <PopoverPrimitive.Portal>
                                <PopoverPrimitive.Content
                                  sideOffset={6}
                                  avoidCollisions
                                  collisionPadding={16}
                                  onOpenAutoFocus={e => e.preventDefault()}
                                  className={POPOVER_CONTENT_CLASS}
                                >
                                  <CalendarCallPopup
                                    call={call}
                                    currentUserId={currentUserId}
                                    onClose={() => setOpenCallId(null)}
                                    onJoinCall={() => {
                                      setOpenCallId(null);
                                      onCallClick(call);
                                    }}
                                    onGotoMessage={() => {
                                      setOpenCallId(null);
                                      onGotoMessage(call);
                                    }}
                                    onDownloadTranscript={() => {
                                      setOpenCallId(null);
                                      onDownloadTranscript(call);
                                    }}
                                    onEditClick={
                                      onEditClick
                                        ? () => {
                                            setOpenCallId(null);
                                            onEditClick(call);
                                          }
                                        : undefined
                                    }
                                    onDeleteClick={
                                      onDeleteClick
                                        ? () => {
                                            setOpenCallId(null);
                                            onDeleteClick(call);
                                          }
                                        : undefined
                                    }
                                    onHideClick={
                                      onHideClick
                                        ? options => {
                                            setOpenCallId(null);
                                            onHideClick(call, options);
                                          }
                                        : undefined
                                    }
                                  />
                                </PopoverPrimitive.Content>
                              </PopoverPrimitive.Portal>
                            </PopoverPrimitive.Root>
                          );
                        })}

                        {overflow > 0 && dayKey && day && (
                          <PopoverPrimitive.Root
                            open={openOverflowDay === dayKey}
                            onOpenChange={open => {
                              setOpenOverflowDay(open ? dayKey : null);
                              if (!open) setOpenOverflowCallId(null);
                            }}
                          >
                            <PopoverPrimitive.Trigger asChild>
                              <Button
                                variant='link'
                                size='sm'
                                onClick={e => e.stopPropagation()}
                                data-track-category='CALLS'
                                data-track-name='calendar-month-overflow'
                                className='justify-start text-[11px] max-sm:text-[10px] max-sm:font-normal text-left'
                              >
                                +{overflow} more
                              </Button>
                            </PopoverPrimitive.Trigger>
                            <PopoverPrimitive.Portal>
                              <PopoverPrimitive.Content
                                sideOffset={6}
                                avoidCollisions
                                collisionPadding={16}
                                onOpenAutoFocus={e => e.preventDefault()}
                                className={POPOVER_CONTENT_CLASS}
                              >
                                {/* Header */}
                                <div className='flex items-center justify-between px-4 pt-4 pb-3'>
                                  <div className='flex items-center gap-2'>
                                    <span className='text-sm font-semibold text-foreground'>
                                      {formatDayLabel(day)}
                                    </span>
                                    <span className='text-xs text-muted-foreground'>
                                      · {dayEvents.length} Events
                                    </span>
                                  </div>
                                  <Button
                                    variant='ghost'
                                    size='iconSm'
                                    aria-label='Close'
                                    onClick={() => {
                                      setOpenOverflowDay(null);
                                      setOpenOverflowCallId(null);
                                    }}
                                    data-track-category='CALLS'
                                    data-track-name='calendar-overflow-close'
                                    className='size-5'
                                  >
                                    <X className='size-4' />
                                  </Button>
                                </div>

                                {/* Event list */}
                                <div className='flex max-h-80 flex-col overflow-y-auto pb-3'>
                                  {dayEvents.map((event, ei) => {
                                    if (event.kind === 'other') {
                                      return (
                                        <MonthOtherUserEventRow
                                          key={`overflow-other-${event.startsAt}-${ei}`}
                                          color={event.color}
                                          slot={event.slot}
                                          userName={event.userName}
                                          variant='overflow'
                                          open={
                                            openOverflowCallId === otherSlotPopoverId(event.slot)
                                          }
                                          onOpenChange={open =>
                                            setOpenOverflowCallId(
                                              open ? otherSlotPopoverId(event.slot) : null,
                                            )
                                          }
                                        />
                                      );
                                    }

                                    const { call } = event;
                                    const meetingStatus = getCurrentUserMeetingStatus(
                                      call,
                                      currentUserId,
                                    );
                                    const isDeclined = meetingStatus === MeetingStatus.DECLINED;
                                    const isMaybe = meetingStatus === MeetingStatus.MAYBE;

                                    return (
                                      <PopoverPrimitive.Root
                                        key={call.id}
                                        open={openOverflowCallId === call.id}
                                        onOpenChange={open =>
                                          setOpenOverflowCallId(open ? call.id : null)
                                        }
                                      >
                                        <PopoverPrimitive.Trigger asChild>
                                          <button className='relative flex items-center gap-2 w-full px-4 py-2 hover:bg-muted/50 transition-colors text-left focus:outline-hidden'>
                                            {isMaybe && call.status !== CallStatus.ENDED && (
                                              <div className='pointer-events-none absolute inset-0 overflow-hidden'>
                                                <div
                                                  className='absolute inset-0'
                                                  style={{
                                                    backgroundImage:
                                                      'repeating-linear-gradient(-18deg, rgba(9, 46, 88, 0.55) 0 1px, transparent 1px 4px)',
                                                  }}
                                                />
                                              </div>
                                            )}
                                            <div className='w-0.5 h-4 rounded-full shrink-0 bg-[#0077FF]' />
                                            <span
                                              className='flex-1 min-w-0 truncate text-sm font-medium text-foreground'
                                              style={{
                                                textDecorationLine: isDeclined
                                                  ? 'line-through'
                                                  : 'none',
                                              }}
                                            >
                                              {call.title ?? 'Call'}
                                            </span>
                                            {call.startsAt && (
                                              <span
                                                className='shrink-0 text-xs tabular-nums text-muted-foreground'
                                                style={{
                                                  opacity: 0.7,
                                                  textDecorationLine: isDeclined
                                                    ? 'line-through'
                                                    : 'none',
                                                }}
                                              >
                                                {formatMonthTimeRange(call.startsAt, call.endsAt)}
                                              </span>
                                            )}
                                          </button>
                                        </PopoverPrimitive.Trigger>
                                        <PopoverPrimitive.Portal>
                                          <PopoverPrimitive.Content
                                            side={isMobile ? 'bottom' : 'right'}
                                            sideOffset={8}
                                            avoidCollisions
                                            collisionPadding={16}
                                            onOpenAutoFocus={e => e.preventDefault()}
                                            className={POPOVER_CONTENT_CLASS}
                                          >
                                            <CalendarCallPopup
                                              call={call}
                                              currentUserId={currentUserId}
                                              onClose={() => setOpenOverflowCallId(null)}
                                              onJoinCall={() => {
                                                setOpenOverflowCallId(null);
                                                setOpenOverflowDay(null);
                                                onCallClick(call);
                                              }}
                                              onGotoMessage={() => {
                                                setOpenOverflowCallId(null);
                                                setOpenOverflowDay(null);
                                                onGotoMessage(call);
                                              }}
                                              onDownloadTranscript={() => {
                                                setOpenOverflowCallId(null);
                                                setOpenOverflowDay(null);
                                                onDownloadTranscript(call);
                                              }}
                                              onEditClick={
                                                onEditClick
                                                  ? () => {
                                                      setOpenOverflowCallId(null);
                                                      setOpenOverflowDay(null);
                                                      onEditClick(call);
                                                    }
                                                  : undefined
                                              }
                                              onDeleteClick={
                                                onDeleteClick
                                                  ? () => {
                                                      setOpenOverflowCallId(null);
                                                      setOpenOverflowDay(null);
                                                      onDeleteClick(call);
                                                    }
                                                  : undefined
                                              }
                                              onHideClick={
                                                onHideClick
                                                  ? options => {
                                                      setOpenOverflowCallId(null);
                                                      setOpenOverflowDay(null);
                                                      onHideClick(call, options);
                                                    }
                                                  : undefined
                                              }
                                            />
                                          </PopoverPrimitive.Content>
                                        </PopoverPrimitive.Portal>
                                      </PopoverPrimitive.Root>
                                    );
                                  })}
                                </div>
                              </PopoverPrimitive.Content>
                            </PopoverPrimitive.Portal>
                          </PopoverPrimitive.Root>
                        )}
                      </div>

                      {/* Date number */}
                      <div className='flex shrink-0 justify-end mt-1'>
                        <span
                          className={cn(
                            'text-xs w-6 h-6 flex items-center justify-center font-medium',
                            isToday
                              ? 'bg-primary text-primary-foreground rounded'
                              : 'text-muted-foreground',
                          )}
                        >
                          {day.getDate()}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};

export default CalendarMonthView;
