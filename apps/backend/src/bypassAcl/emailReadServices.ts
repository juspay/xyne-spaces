import type { Prisma } from '@prisma/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import type { DbTx } from '@/database/db';
import { inWorkspace } from './base';

/**
 * A new email makes the ticket unread for every member who had read it: flags each member's
 * email_reads row whose lastReadEmailAt is older (hasNewEmail, read by the desk label unread
 * counts). Workspace scope: the email_reads ACL limits writes to the caller's own row, but this
 * updates every member's. Runs in the caller's own user and workspace.
 */
export async function flagTicketUnreadForReaders(
  client: DbTx,
  ticketWhere: Prisma.TicketWhereInput,
  lastEmailAt: Date,
): Promise<void> {
  await inWorkspace(
    ['EmailRead'],
    "new email on a ticket: flag every member's read row, not only the caller's",
    currentWorkspaceScope(),
    async () => {
      await client.emailRead.updateMany({
        // hasNewEmail is nullable (no DB default): flag both computed-false and NULL rows.
        where: {
          ticket: ticketWhere,
          lastReadEmailAt: { lt: lastEmailAt },
          OR: [{ hasNewEmail: false }, { hasNewEmail: null }],
        },
        data: { hasNewEmail: true },
      });
    },
  );
}
