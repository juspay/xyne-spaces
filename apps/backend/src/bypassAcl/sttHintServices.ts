import { UserStatus, UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { config } from '@/config/env';
import { asSystem } from './base';

/**
 * Names for the speech-to-text hint list: every bot user, then active human users on our own
 * domain. The list is one global cache shared by every call, so it reads users from every workspace.
 */
export function listSttHintUsers(): Promise<{ botUsers: { name: string }[]; activeUsers: { name: string }[] }> {
  return asSystem(
    ['User'],
    'STT hint names: one global list cached in Redis, built from users in every workspace; warmed by a queue job with no tenant context',
    async () => {
      const [botUsers, activeUsers] = await Promise.all([
        db.user.findMany({
          where: { userType: UserType.BOT },
          select: { name: true },
          orderBy: { name: 'asc' },
        }),
        db.user.findMany({
          where: {
            status: UserStatus.ACTIVE,
            userType: { not: UserType.BOT },
            ...(config.orgEmailDomain
              ? { email: { endsWith: `@${config.orgEmailDomain}`, mode: 'insensitive' as const } }
              : {}),
          },
          select: { name: true },
          orderBy: { name: 'asc' },
        }),
      ]);
      return { botUsers, activeUsers };
    },
  );
}
