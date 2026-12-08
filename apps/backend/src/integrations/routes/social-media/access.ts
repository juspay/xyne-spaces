import { ChannelRole, ChannelType, ChannelVisibility } from '@xyne/shared';
import { db } from '@/database/client';
import { ContractError } from '@/framework/api';

export async function canAccessSocialMediaChannel(
  channelId: string,
  userId: string,
  workspaceId: string,
): Promise<boolean> {
  const channel = await db.channel.findFirst({
    where: {
      id: channelId,
      workspaceId,
      type: ChannelType.SOCIAL_MEDIA,
      OR: [{ visibility: ChannelVisibility.PUBLIC }, { participants: { some: { userId } } }],
    },
    select: { id: true },
  });
  return Boolean(channel);
}

export async function authorizeSocialMediaManager(
  channelId: string,
  userId: string,
  workspaceId: string,
): Promise<void> {
  const channel = await db.channel.findFirst({
    where: { id: channelId, workspaceId, type: ChannelType.SOCIAL_MEDIA },
    select: { createdBy: true },
  });
  if (!channel) throw new ContractError(404, { error: 'Social media desk not found' });
  if (channel.createdBy === userId) return;

  const preference = await db.emailChannelPreference.findUnique({
    where: { channelId },
    select: { ownerUserId: true },
  });
  if (preference?.ownerUserId === userId) return;

  const participant = await db.channelParticipant.findUnique({
    where: { channelId_userId: { channelId, userId } },
    select: { role: true },
  });
  if (participant?.role === ChannelRole.ADMIN) return;

  throw new ContractError(403, { error: 'Only the desk owner or a channel admin can manage this integration' });
}
