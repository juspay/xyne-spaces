import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
// import { MessageType } from '@xyne/shared';
// import type { DbClient } from '@/services/stageReconstructionService';
// import type { PresenceBackfillConfig, PresenceBackfillResult } from '@/services/userPresenceBackfillService';
// import { logger } from '@/utils/logger';
import { inWorkspace } from '../base';

/**
 * Canvases shared to a channel or user group, for a canvas ACL refresh. Runs after the
 * membership row is gone, so it must not be scoped to the actor.
 */
export function findCanvasSharesTo(where: { channelId: string } | { userGroupId: string }) {
  return inWorkspace(
    ['CanvasParticipant'],
    'canvas ACL refresh: runs after the membership row is gone, so it must not be scoped to the actor',
    currentWorkspaceScope(),
    async () => db.canvasParticipant.findMany({ where, select: { canvasId: true } }),
  );
}

/**
 * A release ticket and the dev tickets bundled into it. Workspace scope: the per-user tickets
 * ACL would silently drop dev tickets the status-changer cannot see (e.g. private channels),
 * and every bundled dev ticket must be notified.
 */
export function findReleaseWithDevTickets(releaseTicketId: string) {
  return inWorkspace(
    ['Ticket', 'ApplicationReleaseTicket'],
    'release status notify: every bundled dev ticket, not only the ones the status-changer can see',
    currentWorkspaceScope(),
    async () => {
      const release = await db.ticket.findUnique({
        where: { id: releaseTicketId },
        select: { id: true, xyneId: true },
      });
      if (!release) return { release: null, devTickets: [] };

      const artRows = await db.applicationReleaseTicket.findMany({
        where: { releaseId: releaseTicketId },
        select: { ticketId: true },
      });
      const devTicketIds = Array.from(new Set(artRows.map(row => row.ticketId)));
      if (devTicketIds.length === 0) return { release, devTickets: [] };

      const devTickets = await db.ticket.findMany({
        where: { id: { in: devTicketIds } },
        select: {
          id: true,
          xyneId: true,
          conversationId: true,
          workspaceId: true,
          channelId: true,
          createdBy: true,
          assignedTo: true,
        },
      });
      return { release, devTickets };
    },
  );
}

/** Subscribed participants of a dev ticket's thread, for the release activity feed. */
export function findSubscribedConversationParticipants(conversationId: string) {
  return inWorkspace(
    ['ConversationParticipant'],
    "release status notify: every subscribed participant of the dev ticket's thread, not only the caller",
    currentWorkspaceScope(),
    async () =>
      db.conversationParticipant.findMany({
        where: { conversationId, isSubscribed: true },
        select: { userId: true },
      }),
  );
}

// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
// /** System messages on the tickets' conversations since `cutoff`, for stage reconstruction. */
// export function findStageReconstructionSystemMessages(
//   client: DbClient,
//   conversationIds: string[],
//   cutoff: Date,
// ) {
//   return inWorkspace(
//     ['Message'],
//     "stage reconstruction: reads every ticket's system messages, whoever sent them",
//     currentWorkspaceScope(),
//     async () =>
//       client.message.findMany({
//         where: {
//           conversationId: { in: conversationIds },
//           msgType: MessageType.SYSTEM,
//           createdAt: { gt: cutoff },
//         },
//         select: {
//           messageId: true,
//           conversationId: true,
//           createdAt: true,
//           content: true,
//           metadata: true,
//           workspaceId: true,
//         },
//         orderBy: [{ createdAt: 'asc' }, { messageId: 'asc' }],
//       }),
//   );
// }
//
// const DEFAULT_CONFIG: PresenceBackfillConfig = {
//   batchSize: 100,
//   sleepMs: 1000,
// };
//
// const sleep = (ms: number): Promise<void> =>
//   new Promise((resolve) => setTimeout(resolve, ms));
//
// /**
//  * One-time backfill of the presence display columns from user_presence into users, for every
//  * user of the workspace: a migration sweep, not one member's own rows.
//  */
// export function backfillPresenceToUsersInWorkspace(
//   config: Partial<PresenceBackfillConfig> = {},
// ): Promise<PresenceBackfillResult> {
//   return inWorkspace(
//     ['UserPresence', 'User'],
//     "presence backfill: copies every user's presence row, not only the caller's",
//     currentWorkspaceScope(),
//     async () => {
//       const { batchSize, sleepMs } = { ...DEFAULT_CONFIG, ...config };
//       const startTime = new Date();
//
//       logger.info(
//         `[PRESENCE-BACKFILL] Starting — batchSize=${batchSize}, sleepMs=${sleepMs}`,
//       );
//
//       let total = 0;
//       let updated = 0;
//       let skipped = 0;
//       let cursor: string | undefined;
//
//       while (true) {
//         const batch = await db.userPresence.findMany({
//           take: batchSize,
//           ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
//           select: {
//             id: true,
//             userId: true,
//             statusEmoji: true,
//             statusContent: true,
//             statusExpiryAt: true,
//             lastActiveAt: true,
//             notificationsPausedUntil: true,
//             assignmentUnavailableUntil: true,
//           },
//           orderBy: { id: 'asc' },
//         });
//
//         if (batch.length === 0) break;
//
//         cursor = batch[batch.length - 1]!.id;
//         total += batch.length;
//
//         for (const presence of batch) {
//           try {
//             // eslint-disable-next-line @typescript-eslint/no-explicit-any
//             await db.user.update({
//               where: { id: presence.userId },
//               data: {
//                 statusEmoji: presence.statusEmoji,
//                 statusContent: presence.statusContent,
//                 statusExpiryAt: presence.statusExpiryAt,
//                 lastActiveAt: presence.lastActiveAt,
//                 notificationsPausedUntil: presence.notificationsPausedUntil,
//                 assignmentUnavailableUntil: presence.assignmentUnavailableUntil,
//               },
//             });
//             updated++;
//           } catch (err) {
//             logger.error(
//               `[PRESENCE-BACKFILL] Failed to update user ${presence.userId}:`,
//               err,
//             );
//             skipped++;
//           }
//         }
//
//         logger.info(
//           `[PRESENCE-BACKFILL] Progress: ${total} processed, ${updated} updated, ${skipped} skipped`,
//         );
//
//         if (sleepMs > 0) await sleep(sleepMs);
//       }
//
//       const endTime = new Date();
//       logger.info(
//         `[PRESENCE-BACKFILL] Complete — total: ${total}, updated: ${updated}, skipped: ${skipped}, duration: ${endTime.getTime() - startTime.getTime()}ms`,
//       );
//
//       return {
//         total,
//         updated,
//         skipped,
//         startTime: startTime.toISOString(),
//         endTime: endTime.toISOString(),
//       };
//     },
//   );
// }
