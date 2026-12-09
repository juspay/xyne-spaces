import { ChannelScopeType, UserType } from '@xyne/shared';
import { DatabaseClient, db } from '@/database/client';
import { inWorkspace } from './base';

/**
 * Names of the workspace's bots, for voice-input keyterms. Read as the asking user, in their
 * workspace: the user ACL would show only the users this person may see, and every bot counts.
 */
export function listWorkspaceBotNames(user: { userId: string; workspaceId: string }): Promise<string[]> {
  return inWorkspace(
    ['User'],
    'voice-input keyterms: every bot of the workspace, not only the ones this user can see',
    { userId: user.userId, workspaceId: user.workspaceId },
    async () => {
      const bots = await db.user.findMany({
        where: { userType: UserType.BOT, workspaceId: user.workspaceId },
        select: { name: true },
        orderBy: { name: 'asc' },
      });
      return bots.map((b) => (b.name || '').trim()).filter(Boolean);
    },
  );
}

/**
 * The user's own name and their recent DM partners' names, for voice-input keyterms. Scoped to
 * the asking user's workspace: the voice-input stream carries no request tenant scope.
 */
export function listPersonalNames(
  user: { userId: string; workspaceId: string },
  recentDmPartners: number,
): Promise<string[]> {
  return inWorkspace(
    ['User', 'Channel', 'ChannelParticipant'],
    "voice-input keyterms: the stream has no tenant scope; the user's own and recent DM partners' names, in their workspace",
    { userId: user.userId, workspaceId: user.workspaceId },
    async () => {
      const db = DatabaseClient.getInstance();
      const [self, dms] = await Promise.all([
        db.user.findUnique({ where: { id: user.userId }, select: { name: true } }),
        db.channel.findMany({
          where: {
            scopeType: ChannelScopeType.DM,
            participants: { some: { userId: user.userId } },
          },
          orderBy: { lastActivityAt: 'desc' },
          take: recentDmPartners,
          select: {
            participants: {
              where: { userId: { not: user.userId } },
              select: { user: { select: { name: true } } },
            },
          },
        }),
      ]);
      return [self?.name, ...dms.flatMap((d) => d.participants.map((p) => p.user.name))]
        .map((name) => (name || '').trim())
        .filter(Boolean);
    },
  );
}
