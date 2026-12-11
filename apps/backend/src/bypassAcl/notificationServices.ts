import { DatabaseClient } from '@/database/client';
import { asSystem } from './base';

const prisma = DatabaseClient.getInstance();

/** orgMemberId for a workspace user id. Push tokens live on the org-scoped auth session, which is
 *  keyed by orgMemberId. Fallback only: fcmService reads it as a plain query whenever a workspace
 *  is in context; this runs only with none (a push job queued without its workspace). */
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

