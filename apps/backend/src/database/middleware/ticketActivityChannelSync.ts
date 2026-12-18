import { Prisma } from '@prisma/client';
import { logger } from '@/utils/logger';
import type { Db } from '@/database/db';
import { findTicketChannelIdsForActivitySync } from '@/bypassAcl/prismaHookServices';

/**
 * Prisma query extension that denormalizes ticket.channelId onto every
 * TicketActivity row at write time. Desk metrics query ticket_activities
 * alone (scoped by channelId + timestamp), so rows written without a
 * channelId would be invisible to those metrics.
 *
 * Zero mutations don't go through Prisma; the tx.mutate.ticket_activities
 * insert sites pass channelId explicitly. This middleware covers the many
 * Prisma-direct writers (workers, importers, side-effect handlers, services)
 * without each having to look the channel up.
 *
 * The ticket lookup goes through `getDb()`, the ACL-scoped client, with
 * the caller's workspace scope (bypassAcl/prismaHookServices.ts), and outside
 * the caller's transaction: an activity created in the same transaction as its
 * ticket won't resolve, so
 * those callers must pass channelId themselves (the ticket-creation path does).
 */
export const ticketActivityChannelSyncExtension = (getDb: () => Db) => Prisma.defineExtension({
  name: 'ticket-activity-channel-sync',
  query: { ticketActivity: { async $allOperations({ model, operation, args, query }) {
    const params = { model, action: operation, args: args as Record<string, any> | undefined };
    const next = () => query(args);

    try {
      if (params.action === 'create') {
        const data = params.args?.data as Record<string, unknown> | undefined;
        if (data && data.channelId === undefined && typeof data.ticketId === 'string') {
          const channelId = await findTicketChannelIdsForActivitySync(getDb(), [data.ticketId]);
          data.channelId = channelId.get(data.ticketId) ?? null;
        }
      } else if (params.action === 'createMany') {
        const rows = params.args?.data as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(rows)) {
          const missing = rows.filter(
            r => r.channelId === undefined && typeof r.ticketId === 'string',
          );
          if (missing.length > 0) {
            const channelIds = await findTicketChannelIdsForActivitySync(
              getDb(),
              [...new Set(missing.map(r => r.ticketId as string))],
            );
            for (const row of missing) {
              row.channelId = channelIds.get(row.ticketId as string) ?? null;
            }
          }
        }
      }
    } catch (err) {
      // Never fail the activity write over the denormalization; the row just
      // lands with channelId null (same as pre-feature behavior).
      logger.error('[TicketActivityChannelSync] channelId lookup failed', { error: err });
    }

    // `args` is passed on as it is: the channelId set above was written into its data.
    return next();
  } } },
});
