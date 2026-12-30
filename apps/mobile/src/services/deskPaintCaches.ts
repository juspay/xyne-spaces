import { clearDeskContactsCache } from '../features/xyne-desks/detail/components/mailbox-reply/desk-contacts-cache';
import { clearChannelTicketsPaintCache } from '../features/channel-tickets/utils/channel-tickets-paint-cache';
import { clearTicketDetailPaintCache } from '../features/xyne-desks/detail/utils/ticket-detail-paint-cache';
import { clearDesksPaintCache } from '../features/xyne-desks/list/utils/desks-list-paint-cache';
import { clearTicketsPaintCache } from '../features/xyne-desks/tickets/utils/tickets-list-paint-cache';

/**
 * Empties the lists kept in memory so desk screens paint at once: desks, each desk's tickets,
 * opened tickets, a channel's tickets and a desk's contacts. They belong to the account and workspace being left.
 */
export function clearDeskPaintCaches(): void {
  clearDesksPaintCache();
  clearTicketsPaintCache();
  clearTicketDetailPaintCache();
  clearChannelTicketsPaintCache();
  clearDeskContactsCache();
}
