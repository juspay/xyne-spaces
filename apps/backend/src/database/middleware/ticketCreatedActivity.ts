import { Prisma } from '@prisma/client';
import { ActivityType } from '@xyne/shared';
import { logger } from '@/utils/logger';
import type { Db } from '@/database/db';
import { createTicketCreatedActivity } from '@/bypassAcl/prismaHookServices';

/**
 * Writes a TICKET_CREATED activity after every Prisma ticket create.
 *
 * The activity is written through `getDb()`, the ACL-scoped client, with
 * the caller's workspace scope (bypassAcl/prismaHookServices.ts), so it is
 * stamped and checked like any other write.
 */
export const ticketCreatedActivityExtension = (getDb: () => Db) => Prisma.defineExtension({
  name: 'ticket-created-activity',
  query: { ticket: { async create({ args, query }) {
    const result = (await query(args)) as Record<string, unknown> | null;

    if (result?.id && result?.channelId) {
      await createTicketCreatedActivity(getDb(), {
        ticketId: result.id as string,
        updatedBy: result.createdBy as string,
        timestamp: result.createdAt as Date,
        activityType: ActivityType.TICKET_CREATED,
        channelId: result.channelId as string,
        workspaceId: result.workspaceId as string,
        value: {
          field: 'ticketCreated',
          priority: result.priority as string,
          stageName: result.stageName as string,
          statusV2: result.statusV2 as string,
        } as Prisma.InputJsonValue,
      }).catch(err => logger.error('[TicketCreatedActivity] Failed to write TICKET_CREATED activity', { ticketId: result.id, err }));
    }

    return result;
  } } },
});
