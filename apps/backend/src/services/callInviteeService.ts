import { DatabaseClient } from '@/database/client';
import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';

/**
 * Whom a call may ring or list: users of the call's workspace, and participants of its channel (how a
 * shared channel's members from another workspace are reached). Returns the ids of `userIds` that are
 * neither. The Zero path has the same rule in CallParticipantsACL.
 */
async function unreachable(userIds: readonly string[], workspaceId: string, channelId?: string | null): Promise<string[]> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return [];
  const db = DatabaseClient.getInstance();
  const [users, members] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true } }),
    channelId ? db.channelParticipant.findMany({ where: { channelId, userId: { in: ids } }, select: { userId: true } }) : [],
  ]);
  const reachable = new Set([...users.map((user) => user.id), ...members.map((member) => member.userId)]);
  return ids.filter((id) => !reachable.has(id));
}

/** 400 when any of `userIds` is not someone a call in this workspace (and channel) may invite. */
export async function assertInvitable(userIds: readonly string[] | undefined, workspaceId: string, channelId?: string | null): Promise<void> {
  const refused = await unreachable(userIds ?? [], workspaceId, channelId);
  if (refused.length === 0) return;
  logger.warn('call_invite_refused_out_of_workspace', { workspaceId, count: refused.length });
  throw new ContractError(400, { success: false, error: 'Some of the people invited are not in this workspace' });
}

export async function isInvitable(userId: string, workspaceId: string, channelId?: string | null): Promise<boolean> {
  return (await unreachable([userId], workspaceId, channelId)).length === 0;
}
