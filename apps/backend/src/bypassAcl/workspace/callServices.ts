import { CallType, EntityUserAccess, ShareableEntityType } from '@xyne/shared';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import type { Db } from '@/database/db';
import { inWorkspace } from '../base';

/**
 * Rewrites a call's existing detailed-summary message. The row belongs to the bot, not the
 * caller, so it runs above the caller's own scope.
 */
export async function updateDetailedSummaryMessage(
  prisma: Db,
  messageId: string,
  data: Parameters<Db['message']['update']>[0]['data'],
): Promise<void> {
  await inWorkspace(
    ['Message'],
    "detailed summary update: the message row belongs to the bot, not the caller",
    currentWorkspaceScope(),
    async () =>
      prisma.message.update({
        where: { messageId },
        data,
      }),
  );
}

/**
 * Looks a recording up for a transcript-doc refresh. Workspace scope: the actor may no longer
 * be able to read the recording (after a self-revoke, say) and the refresh must still run.
 */
export function findCallForTranscriptRefresh(where: { id: string } | { externalId: string }) {
  return inWorkspace(
    ['Call'],
    'recording transcript refresh: the actor may no longer be able to read the recording',
    currentWorkspaceScope(),
    async () => db.call.findUnique({ where, select: { id: true, workspaceId: true, callType: true } }),
  );
}

/**
 * Every recording shared to a channel or user group, for a transcript ACL refresh. Runs after
 * the membership row is gone, so it must not be scoped to the actor.
 */
export function findRecordingsSharedTo(where: { channelId: string } | { userGroupId: string }) {
  return inWorkspace(
    ['EntityAccess', 'Call'],
    'recording ACL refresh: runs after the membership row is gone, so it must not be scoped to the actor',
    currentWorkspaceScope(),
    async () => {
      const shares = await db.entityAccess.findMany({
        where: {
          ...where,
          shareableEntityType: ShareableEntityType.NOTE_TAKER,
          entityUserAccess: { not: EntityUserAccess.REVOKED },
        },
        select: { entityId: true },
      });
      const callIds = Array.from(new Set(shares.map(s => s.entityId)));
      if (callIds.length === 0) return [];
      return db.call.findMany({
        where: { id: { in: callIds }, callType: CallType.HEADLESS },
        select: { id: true, workspaceId: true, callType: true },
      });
    },
  );
}
