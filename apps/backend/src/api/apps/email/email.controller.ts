import { api, type RouteResponse } from '@xyne/spec';
import { appPermission, botChannel } from '@/apps/access';
import { getEmailReplies } from '@/apps/core/emailUtils';
import { resolveChannelId } from '@/apps/utils/channelUtils';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { notAnObject, sendReplyAnswer } from '../../email/email.controller';

// ─── Desk email for bots (/apps/email/...), bot token ─────────────────────────

/** GET /apps/email/emailReplies: a conversation's emails, a page at a time. */
export const emailReplies = controller(
  api.apps.email.emailReplies,
  {
    checks: { permission: appPermission('email:read'), channel: botChannel({ allowDm: false, source: 'query' }) },
    parent: { kind: 'conversation', from: 'query.conversationId' },
    invalidRequest: () => new ContractError(400, { error: 'Validation error', code: 'VALIDATION_ERROR', message: 'Invalid query parameters' }),
  },
  async ({ query }) => {
    try {
      const { channelId, channelName, conversationId, limit, cursor } = query;
      const resolvedChannelId = await resolveChannelId(channelId, conversationId, channelName);
      return await getEmailReplies(resolvedChannelId, conversationId, limit, cursor);
    } catch (error) {
      logger.error('Error fetching email replies:', error);
      if (error instanceof Error) {
        if (error.message.includes('Invalid cursor format')) throw new ContractError(400, { error: error.message, code: 'INVALID_CURSOR' });
        if (error.message.includes('not found')) throw new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
      }
      throw new ContractError(500, { error: 'Internal server error' });
    }
  },
);

/**
 * POST /apps/email/:conversationId/reply: the dashboard's reply (api.email.reply), sent as the bot.
 * Sending mail needs email:write; email:read alone only reads the thread. sendReply then lets only
 * a member of the conversation's channel reply.
 */
export const replyToEmail = controller(
  api.apps.email.reply,
  { checks: { permission: appPermission('email:write') }, invalidRequest: notAnObject, parent: { kind: 'conversation', from: 'params.conversationId' } },
  async ({ params, body, user }) =>
    (await sendReplyAnswer(params.conversationId, body, user)) as RouteResponse<typeof api.apps.email.reply>,
);
