import { lockTicketRow } from '@/bypassAcl/rowLockServices';
import type { DbTicket, DbTx } from '@/database/db';

/** Ticket columns a caller re-reads under the row lock. */
type LockedTicketColumn = 'metadata' | 'eta' | 'statusV2' | 'stageName';

/**
 * Locks a ticket row for the rest of the transaction (raw SQL, returns 0/1 only), then reads the
 * columns the caller decides on with a plain query. Null when the ticket does not exist. A ticket
 * that is locked but not readable throws: deciding on empty values would overwrite the row with them.
 */
export async function readLockedTicket<K extends LockedTicketColumn>(
  tx: DbTx,
  ticketId: string,
  columns: readonly K[],
): Promise<Pick<DbTicket, K> | null> {
  if ((await lockTicketRow(tx, ticketId)) === 0) return null;
  const select = Object.fromEntries(columns.map(c => [c, true])) as Record<LockedTicketColumn, boolean>;
  const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, select });
  if (!ticket) throw new Error(`Ticket ${ticketId} is locked but not readable in this context`);
  return ticket as unknown as Pick<DbTicket, K>;
}
