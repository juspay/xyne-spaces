import { DatabaseClient } from '@/database/client';
import { asSystem } from './base';

const prisma = DatabaseClient.getInstance();

/** orgMemberId for a workspace user id. Push tokens live on the org-scoped auth session, which is
 *  keyed by orgMemberId. Fallback only: fcmService reads it as a plain query whenever a workspace
 *  is in context; this runs only with none (a push job queued without its workspace). */
/** The recipient's workspace: the keys an FCM answer read through the egress gateway is read under. */
export function getPushRecipientWorkspaceIdQuery(userId: string): Promise<string | null> {
  return asSystem(
    ['User'],
    "push delivery: the recipient's workspace, whose keys read FCM's answer through the egress gateway; workspace is unknown at send time",
    async () => {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
      return user?.workspaceId ?? null;
    },
  );
}

export function getOrgMemberIdForUserQuery(userId: string): Promise<string | null> {
  return asSystem(
    ['User'],
    'push delivery: resolving the recipient\'s orgMemberId to find their org-scoped auth sessions; workspace is unknown at send time',
    async () => {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgMemberId: true } });
      return user?.orgMemberId ?? null;
    },
  );
}

