import { PrismaClient, Prisma } from '@prisma/client';
import { ActivityType } from '@xyne/shared';
import { logger } from '@/utils/logger';
import type { Db } from '@/database/db';
import { inWorkspace } from '@/bypassAcl/base';
import { currentWorkspaceScope } from '@/database/tenant/context';

/**
 * Writes a TICKET_CREATED activity after every Prisma ticket create.
 *
 * `raw` is only where the hook is registered (`$use` exists on the base client
 * alone). The activity is written through `getDb()`, the ACL-scoped client, with
 * the caller's workspace scope, so it is stamped and checked like any other write.
 */
export function setupTicketCreatedActivity(raw: PrismaClient, getDb: () => Db): void {
  raw.$use(async (params, next) => {
    if (params.model !== 'Ticket' || params.action !== 'create') {
      return next(params);
    }

    const result = await next(params);

    if (result?.id && result?.channelId) {
      await inWorkspace(
        ['TicketActivity'],
        'ticket created activity: record TICKET_CREATED for the new ticket',
        currentWorkspaceScope(),
        () => getDb().ticketActivity.create({
          data: {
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
          },
        }),
      ).catch(err => logger.error('[TicketCreatedActivity] Failed to write TICKET_CREATED activity', { ticketId: result.id, err }));
    }

    return result;
  });
}
