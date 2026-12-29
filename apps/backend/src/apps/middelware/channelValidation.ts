import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { repositories } from "@/database/repositories";
import { openBotDmForUser } from "@/bypassAcl/appServices";
import { logger } from "@/utils/logger";

export const ChannelValidationSchema = z.object({
  channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
  channelName: z.string().min(1, 'Channel name is required').trim().optional(),
  conversationId: z.string().min(1, 'Conversation ID is required').trim().optional(),
  userId: z.string().min(1, 'User ID is required').trim(),
}).refine(
  data => !!data.channelId || !!data.channelName || !!data.conversationId,
  { message: 'Either channelId, channelName, or conversationId is required', path: ['channelId'] }
);

/**
 * Helper function to send error response
 */
function sendError(res: Response, status: number, error: string, message: string): void {
  res.status(status).json({
    error,
    message,
  });
}

export type ChannelAccessResult =
  | { ok: true; channelId: string }
  | { ok: false; status: number; error: string; message: string };

/**
 * Resolve the channel a request names (channelId, else channelName, else conversationId) and
 * check the bot user is a participant. No req/res: the middlewares below and the typed routes'
 * access checks (apps/access.ts) both use it.
 */
export async function checkChannelAccess(
  channelId: string | undefined,
  channelName: string | undefined,
  conversationId: string | undefined,
  userId: string,
): Promise<ChannelAccessResult> {
  let resolvedChannelId = channelId;

  // Resolve channelId from channelName if not provided
  if (!resolvedChannelId && channelName) {
    const channel = await repositories.channels.findByName(channelName);
    if (!channel) {
      logger.warn(`[CHANNEL-VALIDATION] Channel with name "${channelName}" not found`);
      return { ok: false, status: 404, error: 'Not Found', message: 'Channel not found' };
    }
    resolvedChannelId = channel.id;
  }

  // Resolve channelId from conversationId if still not provided
  if (!resolvedChannelId && conversationId) {
    const conversation = await repositories.conversations.findById(conversationId);
    if (!conversation) {
      logger.warn(`[CHANNEL-VALIDATION] Conversation ${conversationId} not found`);
      return { ok: false, status: 404, error: 'Not Found', message: 'Conversation not found' };
    }
    resolvedChannelId = conversation.channelId;
  }

  if (!resolvedChannelId) {
    logger.warn('[CHANNEL-VALIDATION] Unable to resolve channelId from request');
    return { ok: false, status: 400, error: 'Bad Request', message: 'Channel ID is required' };
  }

  // Validate channel exists
  const channel = await repositories.channels.findById(resolvedChannelId);
  if (!channel) {
    logger.warn(`[CHANNEL-VALIDATION] Channel ${resolvedChannelId} not found`);
    return { ok: false, status: 404, error: 'Not Found', message: 'Channel not found' };
  }

  // Validate user is a participant
  const isParticipant = await repositories.channelParticipants.isParticipant(
    resolvedChannelId,
    userId
  );

  if (!isParticipant) {
    logger.warn(`[CHANNEL-VALIDATION] User ${userId} does not have access to channel ${resolvedChannelId}`);
    return { ok: false, status: 403, error: 'Forbidden', message: 'Bot does not have channel access' };
  }

  // Only the channel was checked: a conversation named beside it must be one of that channel's.
  if (conversationId && (channelId || channelName) && !(await isConversationInChannel(conversationId, resolvedChannelId))) {
    return { ok: false, status: 404, error: 'Not Found', message: 'Conversation not found' };
  }

  return { ok: true, channelId: resolvedChannelId };
}

export async function isConversationInChannel(conversationId: string, channelId: string): Promise<boolean> {
  const conversation = await repositories.conversations.findById(conversationId);
  return conversation?.channelId === channelId;
}

/**
 * Helper function to resolve and validate channel access
 */
async function resolveAndValidateChannel(
  channelId: string | undefined,
  channelName: string | undefined,
  conversationId: string | undefined,
  userId: string,
  res: Response
): Promise<string | null> {
  const result = await checkChannelAccess(channelId, channelName, conversationId, userId);
  if (!result.ok) {
    sendError(res, result.status, result.error, result.message);
    return null;
  }
  return result.channelId;
}

/**
 * Validate the app bot has access to every channel in the list (parallel lookups).
 */
export async function validateChannelIdsAccess(
  channelIds: string[],
  userId: string,
): Promise<{ ok: true } | { ok: false; status: number; error: string; message: string }> {
  const uniqueChannelIds = [...new Set(channelIds.map(id => id.trim()).filter(Boolean))];
  if (uniqueChannelIds.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'Bad Request',
      message: 'At least one channelId is required',
    };
  }

  const results = await Promise.all(
    uniqueChannelIds.map(async channelId => {
      const channel = await repositories.channels.findById(channelId);
      if (!channel) {
        logger.warn(`[CHANNEL-VALIDATION] Channel ${channelId} not found`);
        return {
          ok: false as const,
          status: 404,
          error: 'Not Found',
          message: `Channel ${channelId} not found`,
        };
      }

      const isParticipant = await repositories.channelParticipants.isParticipant(
        channelId,
        userId,
      );
      if (!isParticipant) {
        logger.warn(
          `[CHANNEL-VALIDATION] User ${userId} does not have access to channel ${channelId}`,
        );
        return {
          ok: false as const,
          status: 403,
          error: 'Forbidden',
          message: `Bot does not have channel access to ${channelId}`,
        };
      }

      return { ok: true as const };
    }),
  );

  const failed = results.find(result => !result.ok);
  if (failed && !failed.ok) {
    return failed;
  }

  return { ok: true };
}

/**
 * Middleware to validate channel access for GET requests
 * Reads channelId and conversationId from query params, userId from the
 * authenticated app user (req.user, set by authenticateApp)
 */
export async function validateChannelAccessForGet(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const channelId = req.query.channelId as string | undefined;
    const channelName = req.query.channelName as string | undefined;
    const conversationId = req.query.conversationId as string | undefined;
    const userId = req.user?.id;

    const validationResult = ChannelValidationSchema.safeParse({
      channelId,
      channelName,
      conversationId,
      userId,
    });

    if (!validationResult.success) {
      sendError(res, 400, 'Bad Request', 'Validation error');
      return;
    }

    const validated = validationResult.data;
    const resolvedChannelId = await resolveAndValidateChannel(
      validated.channelId,
      validated.channelName,
      validated.conversationId,
      validated.userId,
      res
    );

    if (!resolvedChannelId) {
      return; // Error already sent
    }

    next();
  } catch (error) {
    logger.error('[CHANNEL-VALIDATION] Unexpected error in GET channel validation middleware:', error);
    sendError(res, 500, 'Internal Server Error', 'Failed to validate channel access');
  }
}

/**
 * Middleware to validate channel access for POST requests
 * Reads channelId and conversationId from body, userId from the
 * authenticated app user (req.user, set by authenticateApp)
 */
export async function validateChannelAccessForPost(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const channelId = req.body.channelId;
    const channelName = req.body.channelName;
    const conversationId = req.body.conversationId;
    const userId = req.user?.id;

    const validationResult = ChannelValidationSchema.safeParse({
      channelId,
      channelName,
      conversationId,
      userId,
    });

    if (!validationResult.success) {
      sendError(res, 400, 'Bad Request', 'Validation error');
      return;
    }

    const validated = validationResult.data;
    const resolvedChannelId = await resolveAndValidateChannel(
      validated.channelId,
      validated.channelName,
      validated.conversationId,
      validated.userId,
      res
    );

    if (!resolvedChannelId) {
      return; // Error already sent
    }

    next();
  } catch (error) {
    logger.error('[CHANNEL-VALIDATION] Unexpected error in POST channel validation middleware:', error);
    sendError(res, 500, 'Internal Server Error', 'Failed to validate channel access');
  }
}

/**
 * Resolve a `channelId` that is really a *user* id into the bot's DM channel
 * with that user — the native counterpart of what the Slack adapter does when
 * chat.postMessage's `channel` carries a user id instead of a channel id.
 *
 * Only runs when the id names no channel, so every request that already
 * resolved to a real channel keeps taking exactly the same path. Returns null
 * when the value is not a user of the bot's own workspace, which leaves the
 * usual "Channel not found" response to the caller.
 */
export async function resolveBotDmChannelId(
  channelId: string | undefined,
  botUserId: string,
  workspaceId: string | undefined,
): Promise<string | null> {
  if (!channelId || !workspaceId) return null;

  const channel = await repositories.channels.findById(channelId);
  if (channel) return null;

  // Tenant isolation, same rule as POST /channel/openDm: a user from another
  // workspace must be indistinguishable from an unknown id.
  const targetUser = await repositories.users.findById(channelId);
  if (!targetUser || targetUser.workspaceId !== workspaceId) return null;

  // Opening a bot's DM runs as a service actor (see openBotDmForUser); the channel and user
  // lookups above stay under the request's own actor.
  const dmChannel = await openBotDmForUser(botUserId, workspaceId, targetUser.id);
  logger.info(
    `[CHANNEL-VALIDATION] Resolved user ${targetUser.id} to bot DM channel ${dmChannel.id}`,
  );
  return dmChannel.id;
}

/**
 * Channel validation for POST routes that also accept a user id as `channelId`,
 * addressing the bot's DM with that user (chat/postMessage).
 *
 * The DM is opened if it doesn't exist yet, and the participant check is skipped
 * for it — the bot is a participant of its own DM by construction. The resolved
 * DM channel id is handed to the controller on `req._resolvedChannelId`;
 * anything that is not a DM target falls through to validateChannelAccessForPost
 * unchanged.
 */
export async function validateChannelAccessForPostWithDm(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : undefined;
    const dmChannelId = await resolveBotDmChannelId(
      channelId,
      req.user?.id ?? '',
      req.user?.workspaceId,
    );

    if (dmChannelId) {
      req._resolvedChannelId = dmChannelId;
      next();
      return;
    }
  } catch (error) {
    logger.error('[CHANNEL-VALIDATION] Failed to resolve DM target:', error);
    sendError(res, 500, 'Internal Server Error', 'Failed to validate channel access');
    return;
  }

  await validateChannelAccessForPost(req, res, next);
}
