import { DatabaseClient } from '@/database/client';
import type { TicketUserInfo } from '../types';

// The bot ticket routes (/api/apps/ticket/...) are typed: src/api/apps/ticket (contracts in
// @xyne/spec, api.apps.ticket). What is left here is shared with other modules.

export const prismaClient = DatabaseClient.getInstance();

/**
 * Batch-resolve user ids to { userId, email, name, displayName } so ticket
 * responses can expose who a ticket is assigned to / created by without the
 * caller making a follow-up users lookup.
 */
export const getTicketUserInfoMap = async (
  userIds: Array<string | null | undefined>,
): Promise<Map<string, TicketUserInfo>> => {
  const ids = Array.from(new Set(userIds.filter((id): id is string => !!id)));
  if (ids.length === 0) return new Map();

  const users = await prismaClient.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, email: true, name: true, displayName: true },
  });
  return new Map(
    users.map(user => [
      user.id,
      { userId: user.id, email: user.email, name: user.name, displayName: user.displayName },
    ]),
  );
};

export const userInfoOrNull = (
  userMap: Map<string, TicketUserInfo>,
  userId: string | null | undefined,
): TicketUserInfo | null => (userId ? userMap.get(userId) ?? null : null);
