import type { Prisma } from '@prisma/client';
import { ActivityType } from '@xyne/shared';

type Tx = Prisma.TransactionClient;

/**
 * A ticket merged into another keeps its dependencies by handing them to the merge target:
 * every BLOCKS edge that named the merged ticket now names the target instead. An edge that would
 * then block a ticket on itself, or repeat an edge the target already has, is removed. LINKED,
 * duplicate and sub-ticket relationships follow their own merge behaviour and are not touched.
 *
 * Runs inside the merge transaction so the edges never point at an archived ticket.
 */
export async function repointBlocksOnMerge(
  tx: Tx,
  input: { workspaceId: string; mergedTicketId: string; targetTicketId: string; channelId?: string | null; userId: string },
): Promise<{ moved: number; removed: number }> {
  const { workspaceId, mergedTicketId, targetTicketId, userId } = input;
  const rows = await tx.ticketReferenceMapping.findMany({
    where: {
      workspaceId,
      relationType: 'BLOCKS',
      OR: [{ sourceTicketId: mergedTicketId }, { targetTicketId: mergedTicketId }],
    },
  });
  let moved = 0;
  let removed = 0;
  for (const row of rows) {
    const blockerId = row.sourceTicketId === mergedTicketId ? targetTicketId : row.sourceTicketId;
    const dependentId = row.targetTicketId === mergedTicketId ? targetTicketId : row.targetTicketId;
    const duplicate =
      blockerId !== dependentId &&
      (await tx.ticketReferenceMapping.findFirst({
        where: { workspaceId, relationType: 'BLOCKS', sourceTicketId: blockerId, targetTicketId: dependentId, NOT: { id: row.id } },
        select: { id: true },
      }));
    if (blockerId === dependentId || duplicate) {
      await tx.ticketReferenceMapping.delete({ where: { id: row.id } });
      removed += 1;
    } else {
      await tx.ticketReferenceMapping.update({
        where: { id: row.id },
        data: { sourceTicketId: blockerId, targetTicketId: dependentId },
      });
      moved += 1;
    }
  }
  if (moved + removed > 0) {
    await tx.ticketActivity.create({
      data: {
        ticketId: targetTicketId,
        workspaceId,
        updatedBy: userId,
        ...(input.channelId ? { channelId: input.channelId } : {}),
        activityType: ActivityType.REFERENCE_TICKET,
        value: { relationType: 'BLOCKS', action: 'merged dependencies', moved, removed },
      },
    });
  }
  return { moved, removed };
}
