import { useMemo, useState } from 'react';
import {
  addDays,
  addWeeks,
  addMonths,
  subDays,
  subWeeks,
  subMonths,
  endOfMonth,
  endOfWeek,
  format,
  isWithinInterval,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import type { Ticket } from '@xyne/shared';
import { CalendarToolbar } from '../CalendarToolbar';
import { MonthView } from '../MonthView';
import { WeekView } from '../WeekView';
import { DayView } from '../DayView';
import { CompactTicketBadge } from '../CompactTicketBadge';
import {
  CalendarDateModeProvider,
  ticketCalendarDate,
  useCalendarDateModeState,
} from '../dateMode';
import { DependencyStateProvider } from '../../Dependencies/DependencyStateContext';
import { useDependencyHighlightStore } from '../../Dependencies/dependencyHighlightStore';
import type { CalendarViewMode, CalendarViewProps } from './types';

/** Tickets with no due date have no place on the due-date calendar; they wait here instead. */
const NO_DUE_DATE_PREVIEW = 12;

export function CalendarView({ tickets, onTicketClick }: CalendarViewProps) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [dateMode, setDateMode] = useCalendarDateModeState();
  const [trayOpen, setTrayOpen] = useState(false);

  const handleNavigate = (direction: 'prev' | 'next' | 'today') => {
    switch (direction) {
      case 'prev':
        setCurrentDate(prev =>
          viewMode === 'month'
            ? subMonths(prev, 1)
            : viewMode === 'week'
              ? subWeeks(prev, 1)
              : subDays(prev, 1),
        );
        break;
      case 'next':
        setCurrentDate(prev =>
          viewMode === 'month'
            ? addMonths(prev, 1)
            : viewMode === 'week'
              ? addWeeks(prev, 1)
              : addDays(prev, 1),
        );
        break;
      case 'today':
        setCurrentDate(new Date());
        break;
    }
  };

  const handleTicketClick = (ticket: Ticket) => {
    onTicketClick?.(ticket);
  };

  const dependencyTickets = useMemo(
    () =>
      tickets.map(ticket => ({
        id: ticket.id,
        stageName: ticket.stageName,
        statusV2: ticket.statusV2,
        eta: ticket.eta,
        updatedAt: ticket.updatedAt,
      })),
    [tickets],
  );

  const noDueDate = useMemo(
    () => (dateMode === 'eta' ? tickets.filter(ticket => !ticket.eta) : []),
    [dateMode, tickets],
  );

  // Tickets being traced that sit outside the period on screen: say where they are, so a
  // highlight that points off the page still points somewhere.
  const selectedId = useDependencyHighlightStore(state => state.selectedId);
  const relatedIds = useDependencyHighlightStore(state => state.relatedIds);
  const offScreen = useMemo(() => {
    if (!selectedId) return [];
    const range =
      viewMode === 'month'
        ? { start: startOfMonth(currentDate), end: endOfMonth(currentDate) }
        : viewMode === 'week'
          ? { start: startOfWeek(currentDate), end: endOfWeek(currentDate) }
          : { start: startOfDay(currentDate), end: addDays(startOfDay(currentDate), 1) };
    return tickets.flatMap(ticket => {
      if (ticket.id === selectedId || !relatedIds.has(ticket.id)) return [];
      const placedAt = ticketCalendarDate(ticket, dateMode);
      if (placedAt === null || isWithinInterval(new Date(placedAt), range)) return [];
      return [{ ticket, placedAt }];
    });
  }, [selectedId, relatedIds, tickets, viewMode, currentDate, dateMode]);

  return (
    <DependencyStateProvider tickets={dependencyTickets}>
      <CalendarDateModeProvider mode={dateMode}>
        <div className='flex flex-col h-full bg-background'>
          <CalendarToolbar
            currentDate={currentDate}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            onNavigate={handleNavigate}
            dateMode={dateMode}
            onDateModeChange={setDateMode}
          />

          {offScreen.length > 0 && (
            <div
              className='flex flex-wrap items-center gap-2 border-b border-border bg-muted px-6 py-2 text-xs'
              data-testid='calendar-offscreen-related'
            >
              <span className='text-muted-foreground'>Related, on other dates:</span>
              {offScreen.map(({ ticket, placedAt }) => (
                <button
                  key={ticket.id}
                  type='button'
                  className='rounded-full border border-border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-accent'
                  data-track-category='CALENDAR'
                  data-track-name='JumpToRelatedTicketDate'
                  onClick={() => setCurrentDate(new Date(placedAt))}
                >
                  {ticket.xyneId} → {format(new Date(placedAt), 'MMM d')}
                </button>
              ))}
            </div>
          )}

          {dateMode === 'eta' && noDueDate.length > 0 && (
            <div
              className='border-b border-border bg-muted px-6 py-2'
              data-testid='calendar-no-due-date'
            >
              <button
                type='button'
                className='text-xs font-medium text-muted-foreground hover:text-foreground'
                data-track-category='CALENDAR'
                data-track-name='ToggleNoDueDateTray'
                aria-expanded={trayOpen}
                onClick={() => setTrayOpen(open => !open)}
              >
                {noDueDate.length} without a due date {trayOpen ? '▾' : '▸'}
              </button>
              {trayOpen && (
                <div className='mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3'>
                  {noDueDate.slice(0, NO_DUE_DATE_PREVIEW).map(ticket => (
                    <CompactTicketBadge
                      key={ticket.id}
                      ticket={ticket}
                      onClick={() => handleTicketClick(ticket)}
                    />
                  ))}
                  {noDueDate.length > NO_DUE_DATE_PREVIEW && (
                    <p className='text-xs text-muted-foreground'>
                      and {noDueDate.length - NO_DUE_DATE_PREVIEW} more
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {viewMode === 'month' && (
            <MonthView
              currentDate={currentDate}
              tickets={tickets}
              onTicketClick={handleTicketClick}
            />
          )}

          {viewMode === 'week' && (
            <WeekView
              currentDate={currentDate}
              tickets={tickets}
              onTicketClick={handleTicketClick}
            />
          )}

          {viewMode === 'day' && (
            <DayView
              currentDate={currentDate}
              tickets={tickets}
              onTicketClick={handleTicketClick}
            />
          )}
        </div>
      </CalendarDateModeProvider>
    </DependencyStateProvider>
  );
}
