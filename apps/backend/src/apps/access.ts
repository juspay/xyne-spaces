import crypto from 'node:crypto';
import { AppIncomingWebhookType } from '@xyne/shared';
import { z } from 'zod';
import { repositories } from '@/database/repositories';
import { type AccessCheck, ContractError } from '@/framework/api';
import { decrypt } from '@/services/encryptionService';
import { logger } from '@/utils/logger';
import type { WebhookContext } from './controllers/incomingWebhookController';
import { ChannelValidationSchema, checkChannelAccess, isConversationInChannel, resolveBotDmChannelId } from './middelware/channelValidation';

/**
 * Access checks for typed Xyne Apps routes (a controller's `checks`). They run after the body is
 * checked against its contract and answer exactly as the middlewares they replace
 * (requirePermission, validateChannelAccessForPost, validateChannelAccessForPostWithDm).
 */

/** The app's install must hold `permission` (e.g. `chat:write`). Same 403 as requirePermission. */
export function appPermission(permission: string): AccessCheck<void> {
  return async ({ app }) => {
    const granted = app?.permissions ?? [];
    if (granted.includes(permission)) return;
    const stale = app?.permissionsStale === true;
    logger.warn(`[appPermission] Access denied – missing scope: ${permission}`, { required: permission, granted, stale });
    throw new ContractError(403, {
      error: 'missing_permission',
      required: permission,
      granted,
      ...(stale && {
        reason: 'permissions_stale',
        message: 'App permissions have changed. Please re-install your app permissions to continue.',
      }),
    });
  };
}

/** The channel the bot posts into, as `botChannel` resolved it. */
export type BotChannel = {
  channelId: string;
  /** `channelId` named a user, and this is the bot's DM with them (opened if it did not exist). */
  dm: boolean;
};

const failedToValidate = () =>
  new ContractError(500, { error: 'Internal Server Error', message: 'Failed to validate channel access' });

/**
 * The bot must be a participant of the channel the body (or, with `source: 'query'`, the query) names (channelId, else channelName,
 * else conversationId). With `allowDm`, a `channelId` that names a user of the bot's workspace
 * is the bot's DM with that user (chat/postMessage, like the Slack adapter's chat.postMessage);
 * the participant check is skipped for it, the bot is in its own DM by construction.
 */
export function botChannel(options: { allowDm: boolean; source?: 'body' | 'query' }): AccessCheck<BotChannel> {
  return async ({ body, query, user }) => {
    // GET reads name the channel in the query (validateChannelAccessForGet's rule), writes in the body.
    const { channelId, channelName, conversationId } = ((options.source === 'query' ? query : body) ?? {}) as {
      channelId?: string;
      channelName?: string;
      conversationId?: string;
    };

    if (options.allowDm) {
      let dmChannelId: string | null;
      try {
        dmChannelId = await resolveBotDmChannelId(channelId?.trim(), user?.id ?? '', user?.workspaceId);
      } catch (error) {
        logger.error('[CHANNEL-VALIDATION] Failed to resolve DM target:', error);
        throw failedToValidate();
      }
      if (dmChannelId) {
        if (conversationId && !(await isConversationInChannel(conversationId, dmChannelId))) {
          throw new ContractError(404, { error: 'Not Found', message: 'Conversation not found' });
        }
        return { channelId: dmChannelId, dm: true };
      }
    }

    const validated = ChannelValidationSchema.safeParse({ channelId, channelName, conversationId, userId: user?.id });
    if (!validated.success) {
      throw new ContractError(400, { error: 'Bad Request', message: 'Validation error' });
    }

    let result;
    try {
      result = await checkChannelAccess(
        validated.data.channelId,
        validated.data.channelName,
        validated.data.conversationId,
        validated.data.userId,
      );
    } catch (error) {
      logger.error('[CHANNEL-VALIDATION] Unexpected error in channel access check:', error);
      throw failedToValidate();
    }
    if (!result.ok) {
      throw new ContractError(result.status, { error: result.error, message: result.message });
    }
    return { channelId: result.channelId, dm: false };
  };
}

const IncomingWebhookParamsSchema = z.object({
  workspaceId: z.string().min(1).trim(),
  appId: z.string().min(1).trim(),
  secret: z.string().min(1).trim(),
});

/** The incoming webhook the URL's secret opened: everything its handler posts with but the body. */
export type IncomingWebhook = Omit<WebhookContext, 'body'> & {
  botUser: NonNullable<Awaited<ReturnType<typeof repositories.users.findById>>>;
};

/**
 * `incomingWebhookSecret`'s result. The incoming webhooks have always answered their refusals as
 * plain text (`res.status(400).send('invalid_payload')`, 500 `rollup_error`), which a thrown
 * ContractError (always JSON) cannot say; so a refusal is returned, and the controller sends it.
 */
export type IncomingWebhookAccess =
  | ({ ok: true } & IncomingWebhook)
  | { ok: false; status: 400 | 500; body: 'invalid_payload' | 'rollup_error' };

const invalidPayload = { ok: false, status: 400, body: 'invalid_payload' } as const;

/**
 * An incoming webhook's credential, the `:secret` in its URL (POST /apps/webhooks/...): it must
 * match, in constant time, the decrypted secret of one of the installed app's active webhooks of
 * `expectedType`, the app's bot must belong to `:workspaceId` and be a participant of the
 * webhook's channel. Each failure is a 400 `invalid_payload`, a failure to look it up a 500
 * `rollup_error`, as the controller (resolveWebhookContext) answered.
 */
export function incomingWebhookSecret(expectedType: AppIncomingWebhookType): AccessCheck<IncomingWebhookAccess> {
  return async ({ params }) => {
    const paramsResult = IncomingWebhookParamsSchema.safeParse(params);
    if (!paramsResult.success) {
      logger.warn('[Incoming-Webhook] Invalid incoming webhook params', {
        issues: paramsResult.error.issues,
        expectedType,
      });
      return invalidPayload;
    }
    const { workspaceId, appId, secret } = paramsResult.data;

    try {
      const installedApp = await repositories.installedApps.findFirst({ where: { id: appId } });
      if (!installedApp) return invalidPayload;

      const botUser = await repositories.users.findById(installedApp.userId);
      if (!botUser || botUser.workspaceId !== workspaceId) return invalidPayload;

      const activeWebhooks = await repositories.incomingWebhooks.findActiveByInstalledAppId(installedApp.id);

      let matchedWebhook: (typeof activeWebhooks)[number] | null = null;
      const secretBuffer = Buffer.from(secret, 'utf8');
      for (const webhook of activeWebhooks) {
        try {
          const storedBuffer = Buffer.from(decrypt(webhook.secret), 'utf8');
          if (storedBuffer.length === secretBuffer.length && crypto.timingSafeEqual(storedBuffer, secretBuffer)) {
            matchedWebhook = webhook;
            break;
          }
        } catch (error) {
          logger.warn('[Incoming-Webhook] Failed to decrypt webhook secret during incoming validation', {
            webhookId: webhook.id,
            installedAppId: installedApp.id,
            error,
          });
        }
      }
      if (!matchedWebhook) return invalidPayload;

      const webhookType = (matchedWebhook.type as AppIncomingWebhookType | undefined) ?? AppIncomingWebhookType.SLACK;
      if (webhookType !== expectedType) {
        logger.warn('[Incoming-Webhook] Webhook type mismatch', {
          webhookId: matchedWebhook.id,
          installedAppId: installedApp.id,
          expectedType,
          actualType: webhookType,
        });
        return invalidPayload;
      }

      const { channelId } = matchedWebhook;
      if (!(await repositories.channelParticipants.isParticipant(channelId, installedApp.userId))) return invalidPayload;

      return { ok: true, workspaceId, appId, installedApp, botUser, channelId, webhook: matchedWebhook };
    } catch (error) {
      logger.error('[Incoming-Webhook] Error resolving incoming webhook', { expectedType, error });
      return { ok: false, status: 500, body: 'rollup_error' };
    }
  };
}
