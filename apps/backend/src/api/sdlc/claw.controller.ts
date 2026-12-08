import type { IncomingHttpHeaders } from 'node:http';
import { UserType } from '@xyne/shared';
import { UnreadableString, api } from '@xyne/spec';
import type { z } from 'zod';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import { SdlcHubService, type SdlcActor } from '@/sdlc';
import type { AuthenticatedUser } from '@/types/express';

// ─── SDLC Claw tools that answer sealed text (/sdlc/claw/...) ──────────────────
// Same checks and answers as the Express routes they replace (routes/sdlcClaw.ts, which keeps the rest).

const sdlcHub = new SdlcHubService();
const prisma = DatabaseClient.getInstance();

/** A bad body, answered as routes/sdlcClaw.ts answered a ZodError (zodErrorToAppError: the first issue). */
const invalidRequest = (issues: z.core.$ZodIssue[]) => {
  const issue = issues[0];
  const location = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  return new ContractError(400, { success: false, error: `${location}${issue?.message ?? 'Invalid request'}`, timestamp: new Date().toISOString() });
};
const options = { invalidRequest };

/**
 * Who acts: the user, or, for an app or agent, the workspace user it acts for (the
 * x-xyne-acting-user-id header), who must be a person in the same workspace.
 */
export async function sdlcClawActor(user: AuthenticatedUser | undefined, headers: Readonly<IncomingHttpHeaders>): Promise<SdlcActor> {
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) throw new AppError('Unauthorized', 401);
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { userType: true, workspaceId: true },
  });
  if (row?.userType !== UserType.APP && row?.userType !== UserType.AGENT) return { userId, workspaceId };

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

/** POST /sdlc/claw/entity-links/list. `otherName` is plain (a ticket, a channel) or a sealed title (a canvas, a call). */
export const sdlcClawListEntityLinks = controller(api.sdlc.claw.listEntityLinks, options, async ({ body, user, headers }) => {
  const links = await sdlcHub.listEntityLinks(await sdlcClawActor(user, headers), body);
  return {
    success: true as const,
    // One marked field carries every kind of name, so the plain ones are boxed too.
    links: links.map((link) => ({
      ...link,
      otherName: typeof link.otherName === 'string' ? UnreadableString.make(link.otherName) : link.otherName,
    })),
  };
});

/** POST /sdlc/claw/tracks/list { channelId } */
export const sdlcClawListTracks = controller(api.sdlc.claw.listTracks, options, async ({ body, user, headers }) => {
  const channelId = typeof body.channelId === 'string' && body.channelId ? body.channelId : undefined;
  if (!channelId) throw new AppError('channelId is required', 400);
  const tracks = await sdlcHub.listTracks(await sdlcClawActor(user, headers), channelId);
  return { success: true as const, tracks };
});

/** POST /sdlc/claw/tracks: answers 201. */
export const sdlcClawCreateTrack = controller(api.sdlc.claw.createTrack, options, async ({ body, user, headers }, reply) => {
  const track = await sdlcHub.createTrack(await sdlcClawActor(user, headers), body);
  reply.status(201);
  return { success: true as const, track };
});
