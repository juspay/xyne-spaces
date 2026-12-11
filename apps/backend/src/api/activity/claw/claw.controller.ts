import type { Prisma } from '@prisma/client';
import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { controller } from '@/framework/api';

// ─── The caller's activity feed for Claw (/activity/claw) ──────────────────────
// Always the caller's own rows. clawReader refuses a call without a user, so `user!` below is the caller.

/** GET /activity/claw */
export const clawMyActivity = controller(api.activity.claw.list, async ({ query, user }) => {
  const reader = clawReader(user);
  const where: Prisma.ActivityWhereInput = {
    userId: user!.id,
    ...(query.actions ? { actorAction: { in: query.actions } } : {}),
    ...(query.classification ? { classification: query.classification } : {}),
    ...(query.unreadOnly ? { isRead: false } : {}),
    ...(query.from || query.to ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } } : {}),
  };
  const activities = await reader.db.activity.findMany({
    where: await reader.scope('activity', where),
    // id breaks createdAt ties, so offset pages neither repeat nor skip a row.
    orderBy: [{ createdAt: query.order }, { id: query.order }],
    take: query.limit,
    skip: query.offset,
    select: {
      id: true,
      actorAction: true,
      actorId: true,
      classification: true,
      isRead: true,
      createdAt: true,
      channelId: true,
      conversationId: true,
      messageId: true,
      ticketId: true,
    },
  });
  return { activities };
});
