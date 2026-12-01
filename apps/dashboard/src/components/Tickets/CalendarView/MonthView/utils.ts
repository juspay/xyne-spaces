import { startOfDay, format } from 'date-fns';
import type { Ticket } from '@xyne/shared';
import { ticketCalendarDate, type CalendarDateMode } from '../dateMode';

/**
 * Groups tickets by their creation date (YYYY-MM-DD format)
 */
export function groupTicketsByDate(
  tickets: Ticket[],
  mode: CalendarDateMode = 'created',
): Map<string, Ticket[]> {
  const grouped = new Map<string, Ticket[]>();

  tickets.forEach(ticket => {
    const placedAt = ticketCalendarDate(ticket, mode);
    if (!placedAt) return;
    const dateKey = format(startOfDay(new Date(placedAt)), 'yyyy-MM-dd');
    if (!grouped.has(dateKey)) {
      grouped.set(dateKey, []);
    }
    const ticketsForDate = grouped.get(dateKey);
    if (ticketsForDate) {
      ticketsForDate.push(ticket);
    }
  });

  return grouped;
}
