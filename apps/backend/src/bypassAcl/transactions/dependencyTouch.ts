import type { Prisma } from '@prisma/client';

type TouchTx = Pick<Prisma.TransactionClient, 'ticket'>;

/**
 * Dependency links are not synced to clients (a raw link row would reveal the id of a ticket the
 * viewer cannot read), so clients learn that something changed from the ticket rows they already
 * sync: bumping `updatedAt` on both ends of an edge makes Zero deliver the change to exactly the
 * people who can read each ticket, and their dashboards re-read dependency state.
 */
export async function touchTickets(
  tx: TouchTx,
  ticketIds: ReadonlyArray<string | null | undefined>,
): Promise<void> {
  const ids = [...new Set(ticketIds.filter((id): id is string => typeof id === 'string' && id !== ''))];
  if (ids.length === 0) return;
  await tx.ticket.updateMany({ where: { id: { in: ids } }, data: { updatedAt: new Date() } });
}
