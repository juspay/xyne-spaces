import type { DbTx } from '@/database/db';

export async function syncTicketEmailCount(
  db: DbTx,
  conversationId: string,
): Promise<void> {
  const count = await db.email.count({ where: { conversationId } });
  await db.ticket.updateMany({
    where: { conversationId },
    data: { emailCount: count },
  });
}
