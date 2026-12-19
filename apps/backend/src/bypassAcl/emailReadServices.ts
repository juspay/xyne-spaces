import type { Prisma } from '@prisma/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { db } from '@/database/client';
import type { DbTx } from '@/database/db';
import { asService, inWorkspace } from './base';
import { resolveWorkspaceIdFromModel } from './tenantUtils';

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

/**
 * A desk email whose tags changed (tags/vespaSync.ts): its workspace and its ticket, to re-feed both to Vespa. From a
 * request (the tags controller) it reads in the caller's own scope, so a caller only re-feeds what it can see. From the
 * tag-generation worker, which has no tenant scope, the workspace comes from the email row (workspaceId only, as
 * system) and the email and its ticket are read in that workspace. Null when the email is gone or not visible.
 */
export async function findDeskEmailRefeedTargets(
  emailId: string,
): Promise<{ workspaceId: string; ticketId: string | null } | null> {
  const ambient = currentWorkspaceScope();
  if (ambient) {
    const target = await deskEmailTicket(emailId);
    return target ? { workspaceId: ambient.workspaceId, ticketId: target.ticketId } : null;
  }
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'email', { id: emailId }).catch(() => null);
  if (!workspaceId) {
    return null;
  }
  return asService(
    ['Email', 'Ticket'],
    "tag re-feed: find a desk email's ticket, in the email's workspace",
    'tag-refeed',
    workspaceId,
    async () => {
      const target = await deskEmailTicket(emailId);
      return target ? { workspaceId, ticketId: target.ticketId } : null;
    },
  );
}

/** The email's ticket (by its conversation), in whatever scope the caller runs; null when the email is not found. */
async function deskEmailTicket(emailId: string): Promise<{ ticketId: string | null } | null> {
  const email = await db.email.findUnique({ where: { id: emailId }, select: { conversationId: true } });
  if (!email) {
    return null;
  }
  const ticket = await db.ticket.findFirst({ where: { conversationId: email.conversationId }, select: { id: true } });
  return { ticketId: ticket?.id ?? null };
}
