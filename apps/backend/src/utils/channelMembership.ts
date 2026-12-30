// import { Request } from 'express';
import { ChannelRole, UserStatus, meetsDeskInsightsAccess, type ChannelType } from '@xyne/shared';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { EmailChannelPreferenceRepository } from '@/database/repositories/emailChannelPreferenceRepository';
import type { DbChannel } from '@/database/db';

export type ChannelAccessGranted = {
  ok: true;
  userId: string;
  workspaceId: string;
  channel: DbChannel;
};

export type ChannelAccessDenied = {
  ok: false;
  status: number;
  error: string;
};

export type ChannelAccessResult = ChannelAccessGranted | ChannelAccessDenied;

const channelRepo = new ChannelRepository();
const channelParticipantRepo = new ChannelParticipantRepository();
const emailChannelPreferenceRepo = new EmailChannelPreferenceRepository();

// DISABLED: route removed (/api/channels/:channelId/classification, /api/channels/:channelId/priority-classification, /api/channels/:channelId/ai-retrigger, /api/desk-report); kept for reference. Re-enable by uncommenting.
// /**
//  * Desk endpoints require unconditional channel participation, which is stricter than
//  * ChannelsACL (PUBLIC-or-participant). Callers that also gate on desk ownership pass the
//  * granted result to assertDeskOwner.
//  */
// export function assertChannelMembership(req: Request, channelId: string): Promise<ChannelAccessResult> {
//   return assertChannelMembershipOf(req.user, channelId);
// }

/** The same check from the logged-in user alone (typed routes get the user, never the request). */
export async function assertChannelMembershipOf(
  user: { id?: string; workspaceId?: string } | undefined,
  channelId: string,
): Promise<ChannelAccessResult> {
  const userId = user?.id;
  const workspaceId = user?.workspaceId;

  if (!userId || !workspaceId) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }

  const channel = await channelRepo.findById(channelId);
  if (!channel || channel.workspaceId !== workspaceId) {
    return { ok: false, status: 404, error: 'Channel not found' };
  }

  const isParticipant = await channelParticipantRepo.isParticipant(channelId, userId);
  if (!isParticipant) {
    return { ok: false, status: 403, error: 'Not a member of this channel' };
  }

  return { ok: true, userId, workspaceId, channel };
}

export function assertDeskOwner(
  access: ChannelAccessGranted,
  preferenceOwnerUserId: string | null | undefined,
  denyMessage: string,
): ChannelAccessResult {
  if (access.channel.createdBy === access.userId || preferenceOwnerUserId === access.userId) {
    return access;
  }
  return { ok: false, status: 403, error: denyMessage };
}

/**
 * Everyone allowed to manage a desk's integrations: the channel creator, the desk owner and
 * channel admins — the same three that the desk and social-media connect routes accept — minus
 * deactivated users.
 */
export async function listDeskManagerUserIds(channelId: string): Promise<string[]> {
  const [channel, preference, admins] = await Promise.all([
    db.channel.findUnique({ where: { id: channelId }, select: { createdBy: true } }),
    db.emailChannelPreference.findUnique({ where: { channelId }, select: { ownerUserId: true } }),
    db.channelParticipant.findMany({
      where: { channelId, role: ChannelRole.ADMIN },
      select: { userId: true },
    }),
  ]);
  const userIds = [channel?.createdBy, preference?.ownerUserId, ...admins.map((a) => a.userId)];
  const active = await db.user.findMany({
    where: { id: { in: userIds.filter((id): id is string => Boolean(id)) }, status: UserStatus.ACTIVE },
    select: { id: true },
  });
  return active.map((user) => user.id);
}

/** The active desks of `type` this user manages (the rule of listDeskManagerUserIds), by name. */
export async function listManagedDesks(
  userId: string,
  workspaceId: string,
  type: ChannelType,
): Promise<{ id: string; name: string }[]> {
  const owned = await db.emailChannelPreference.findMany({ where: { ownerUserId: userId }, select: { channelId: true } });
  return db.channel.findMany({
    where: {
      workspaceId,
      type,
      isArchived: false,
      OR: [
        { createdBy: userId },
        { id: { in: owned.map((desk) => desk.channelId) } },
        { participants: { some: { userId, role: ChannelRole.ADMIN } } },
      ],
    },
    select: { id: true, name: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
}

/**
 * Desk-insights ACL shared by metrics, the topics feed and desk reports so the
 * surfaces cannot drift: desk owner OR channel admin — NOT channel.createdBy.
 */
export async function isDeskOwnerOrChannelAdmin(
  channelId: string,
  userId: string | undefined,
  preferenceOwnerUserId: string | null | undefined,
): Promise<boolean> {
  if (!userId) return false;
  if (preferenceOwnerUserId && preferenceOwnerUserId === userId) return true;
  const participant = await channelParticipantRepo.findParticipant(channelId, userId);
  return participant?.role === ChannelRole.ADMIN;
}

/** Caller's SUPPORT access types, direct or via user groups. */
export async function getSupportAccessTypes(userId: string | undefined): Promise<string[]> {
  if (!userId) return [];
  const resource = await repositories.resources.findByName('SUPPORT');
  if (!resource) return [];
  const rows = await repositories.resourceAccess.findUserResourceAccess(userId, resource.id);
  return rows.map(row => row.accessType);
}

/** Desk-insights ACL (metrics, topics, reports): owner/admin, or the desk's SUPPORT tier. */
export async function canViewDeskInsights(
  channelId: string,
  userId: string | undefined,
  preferenceOwnerUserId: string | null | undefined,
): Promise<boolean> {
  if (await isDeskOwnerOrChannelAdmin(channelId, userId, preferenceOwnerUserId)) return true;
  const [supportAccessTypes, minAccessByChannel] = await Promise.all([
    getSupportAccessTypes(userId),
    emailChannelPreferenceRepo.findMetricsMinAccess([channelId]),
  ]);
  return meetsDeskInsightsAccess(supportAccessTypes, minAccessByChannel.get(channelId));
}
