import type { IncomingHttpHeaders } from 'node:http';
import { UserType } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { AppError } from '@/middleware/errorHandler';
import type { AuthenticatedUser } from '@/types/express';
import type { SdlcActor } from './types';

/**
 * Who an /sdlc/claw call acts as: the logged-in user, or, for an app or agent user, the human
 * named in `x-xyne-acting-user-id` (who must be a person in the same workspace).
 */
export async function sdlcClawActor(
  authUser: AuthenticatedUser | undefined,
  headers: Readonly<IncomingHttpHeaders>,
): Promise<SdlcActor> {
  const prisma = DatabaseClient.getInstance();
  const userId = authUser?.id;
  const workspaceId = authUser?.workspaceId;
  if (!userId || !workspaceId) throw new AppError('Unauthorized', 401);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { userType: true, workspaceId: true },
  });
  if (user?.userType !== UserType.APP && user?.userType !== UserType.AGENT) return { userId, workspaceId };

  const actingUserHeader = headers['x-xyne-acting-user-id'];
  const actingUserId = typeof actingUserHeader === 'string' ? actingUserHeader.trim() : '';
  if (!actingUserId) {
    throw new AppError('SDLC app requests require an initiating user', 403);
  }
  const actingUser = await prisma.user.findFirst({
    where: {
      id: actingUserId,
      workspaceId,
      userType: { notIn: [UserType.APP, UserType.AGENT] },
    },
    select: { id: true },
  });
  if (!actingUser) {
    throw new AppError('Initiating user is unavailable in this workspace', 403);
  }
  return { userId: actingUser.id, workspaceId, isApp: true };
}
