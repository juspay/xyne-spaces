import { AutoDraftStatus } from '@xyne/shared';
import { derive } from '@xyne/spec';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { readRowFacts } from '@/database/readFacts';
import type { Db } from '@/database/db';
import type { ChannelRepository } from '@/database/repositories/channelRepository';
import { inWorkspace } from '../base';

/**
 * Drops the ownerless opening auto-draft seed of a conversation once its email went out. The
 * seed row has no owner, so it is resolved above the caller's scope. `out.draftingChannelId`
 * is set when the seed was still GENERATING (set before the delete, so it survives a failed
 * delete as it did inline).
 */
export async function discardOpeningAutoDraftSeed(
  prisma: Db,
  conversationId: string,
  out: { draftingChannelId: string | null },
): Promise<void> {
  await inWorkspace(
    ['EmailDraft'],
    'opening auto-draft discard: the seed row has no owner',
    currentWorkspaceScope(),
    async () => {
      const seed = await prisma.emailDraft.findFirst({
        where: { conversationId, userId: null },
        select: { channelId: true, autoDraftStatus: true },
      });
      if (seed?.autoDraftStatus === AutoDraftStatus.GENERATING) out.draftingChannelId = seed.channelId;
      await prisma.emailDraft.deleteMany({ where: { conversationId, userId: null } });
    },
  );
}

/** Marks a conversation's ownerless auto-draft seed GENERATING, creating it if missing. */
export async function markAutoDraftSeedGenerating(
  prisma: Db,
  channelRepository: ChannelRepository,
  conversationId: string,
  channelId: string,
): Promise<void> {
  await inWorkspace(
    ['EmailDraft', 'Channel'],
    'auto-draft GENERATING mark: the seed row has no owner',
    currentWorkspaceScope(),
    async () => {
      const existingSeed = await prisma.emailDraft.findFirst({
        where: { conversationId, userId: null },
        select: { id: true },
      });
      if (existingSeed) {
        await prisma.emailDraft.update({
          where: { id: existingSeed.id },
          data: { autoDraftStatus: AutoDraftStatus.GENERATING, updatedAt: new Date() },
        });
      } else {
        const workspaceId = await channelRepository.getWorkspaceId(channelId);
        await prisma.emailDraft.create({
          data: {
            conversationId,
            channelId,
            workspaceId,
            userId: null,
            draftContent: '',
            autoDraftStatus: AutoDraftStatus.GENERATING,
          },
        });
      }
    },
  );
}

/** Clears a GENERATING auto-draft seed: deleted when blank, else marked READY. */
export async function clearAutoDraftSeedGenerating(prisma: Db, conversationId: string): Promise<void> {
  await inWorkspace(
    ['EmailDraft'],
    'auto-draft GENERATING clear: the seed row is ownerless',
    currentWorkspaceScope(),
    async () => {
      const seed = await prisma.emailDraft.findFirst({
        where: { conversationId, userId: null, autoDraftStatus: AutoDraftStatus.GENERATING },
        select: { id: true, draftContent: true, workspaceId: true },
      });
      if (!seed) return;
      // The draft is sealed: whether it is blank comes as a fact.
      const facts = await readRowFacts('EmailDraft', seed, { draftContent: { textIsEmpty: derive.textIsEmpty } }, seed.workspaceId);
      if (!seed.draftContent || facts.draftContent?.textIsEmpty !== false) {
        await prisma.emailDraft.delete({ where: { id: seed.id } });
      } else {
        await prisma.emailDraft.update({
          where: { id: seed.id },
          data: { autoDraftStatus: AutoDraftStatus.READY },
        });
      }
    },
  );
}

/**
 * A new email on a ticket: bumps the channel unread count of every member who had caught up
 * with the previous email. Workspace scope: these are other members' status rows.
 */
export async function incrementUnreadForCaughtUpUsers(
  prisma: Db,
  channelId: string,
  userIds: string[],
): Promise<void> {
  await inWorkspace(
    ['ChannelUserStatus'],
    "new ticket email: bump every caught-up member's unread count, not only the caller's",
    currentWorkspaceScope(),
    async () =>
      prisma.channelUserStatus.updateMany({
        where: {
          channelId,
          userId: { in: userIds },
          isDeleted: false,
        },
        data: { unreadCount: { increment: 1 }, updatedAt: new Date() },
      }),
  );
}
