/**
 * Typed routes (integrations/routes/slack-desk.ts before): no req/res, same answers.
 *
 * Slack Desk routes — list available Slack channels and disconnect.
 *
 * Channel creation is handled by POST /api/channels with type: 'SLACK'.
 * These routes provide Slack-specific operations:
 * 1. GET  /channels              — list Slack channels the bot is a member of
 * 2. POST /:channelId/disconnect — deactivate one of the desk's Slack ExternalSources
 */

import { SlackDeskTriggerMode } from '@xyne/shared';
import { api } from '@xyne/spec';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import { db } from '@/database/client';
import { WebClient } from '@slack/web-api';
import { logger } from '@/utils/logger';
import { slackDeskService } from '@/services/slackDeskService';
import { emitEmailSent } from '@/automations/triggers/email-sent.trigger';
import { authorizeAppDeskManager } from '@/api/integrations/app-desk.controller';
import { assertChannelMembershipOf } from '@/utils/channelMembership';
import {
  DESK_SOURCE_PREFIXES,
  buildSlackDeskSourceName,
  extractSlackChannelId,
} from '@/integrations/core/deskSources';
import { decrypt, encrypt } from '@/services/encryptionService';
import { redisService } from '@/services/redisService';
import { slackApiUrl, slackWebClientOptions } from '@/services/slackApiEndpoints';
import { ContractError, controller } from '@/framework/api';

const TAG = '[SlackDesk]';

/**
 * GET /api/integrations/slack-desk/channels
 * Lists Slack channels the bot is already a member of.
 */
export const listSlackChannels = controller(api.integrations.slackDesk.channels, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      const slackSource = await db.externalSource.findFirst({
        where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true },
      });
      if (!slackSource) {
        throw new ContractError(503, { error: 'Slack is not connected for this workspace. Please connect Slack first.' });
      }
      const slackCreds = JSON.parse(decrypt(slackSource.credentials));
      const botToken = slackCreds.botOauthToken;
      if (!botToken) {
        throw new ContractError(503, { error: 'Slack bot token not found in workspace credentials' });
      }

      // Fetch only channels (not DMs) the bot is a member of
      const params = new URLSearchParams({
        types: 'public_channel,private_channel',
        exclude_archived: 'true',
        limit: '200',
      });

      const response = await fetch(`${slackApiUrl('users.conversations')}?${params}`, {
        headers: { Authorization: `Bearer ${botToken}` },
      });

      const data = (await response.json()) as {
        ok: boolean;
        error?: string;
        channels?: Array<{
          id: string;
          name: string;
          is_private: boolean;
          num_members: number;
        }>;
      };

      if (!data.ok) {
        logger.error(`${TAG} Slack users.conversations failed`, { error: data.error });
        throw new ContractError(502, { error: `Slack API error: ${data.error}` });
      }

      const channels = (data.channels || []).map(ch => ({
        id: ch.id,
        name: ch.name,
        is_private: ch.is_private,
        num_members: ch.num_members,
      }));

      // Mark channels that already have an active slack-desk ExternalSource
      const existingSources = await db.externalSource.findMany({
        where: {
          name: { startsWith: DESK_SOURCE_PREFIXES.SLACK },
          isActive: true,
        },
        select: { name: true },
      });

      const claimedChannelIds = new Set(
        existingSources
          .map(s => extractSlackChannelId(s.name))
          .filter((id): id is string => id !== null)
      );

      const available = channels.map(ch => ({
        ...ch,
        alreadyConnected: claimedChannelIds.has(ch.id),
      }));

      return { channels: available };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error listing Slack channels`, { error });
      throw new ContractError(500, { error: 'Failed to list Slack channels' });
    }
  });

/**
 * POST /api/integrations/slack-desk/:conversationId/reply
 * Sends a reply to a Slack thread from the Desk UI.
 *
 * Body: { body: string }
 */
export const replyFromSlackDesk = controller(api.integrations.slackDesk.reply, async (input) => {
    try {
      const { conversationId } = input.params;
      const { body, attachmentIds } = input.body as { body?: string; attachmentIds?: string[] };
      const userId = input.user!.id;

      const ids = Array.isArray(attachmentIds) ? attachmentIds : [];
      if ((!body || typeof body !== 'string' || body.trim().length === 0) && ids.length === 0) {
        throw new ContractError(400, { error: 'body or at least one attachment is required' });
      }

      // Replies are sent as the caller's Slack identity, so require desk participation
      // rather than relying on the tenant ACL's PUBLIC-channel read access.
      const conversation = await db.conversation.findFirst({
        where: { conversationId },
        select: { channelId: true },
      });
      if (!conversation) {
        throw new ContractError(404, { error: 'Conversation not found' });
      }
      const access = await assertChannelMembershipOf(input.user, conversation.channelId);
      if (!access.ok) {
        throw new ContractError(access.status === 403 ? 403 : 404, {
          error: access.status === 403 ? access.error : 'Conversation not found',
        });
      }

      const result = await slackDeskService.sendSlackReply({
        conversationId,
        body: (body ?? '').trim(),
        userId,
        attachmentIds: ids,
      });
      void emitEmailSent(result.emailId);

      return result;
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error sending Slack reply`, { error });
      const message = error instanceof Error ? error.message : 'Failed to send Slack reply';
      throw new ContractError(500, { error: message });
    }
  });

/**
 * POST /api/integrations/slack-desk/:channelId/disconnect
 * Deactivates the ExternalSource for a Slack desk channel.
 */
export const disconnectSlackDesk = controller(api.integrations.slackDesk.disconnect, async (input) => {
    try {
      const { channelId } = input.params;
      const { slackChannelId } = input.body as { slackChannelId?: string };

      await authorizeAppDeskManager(channelId, input.user!.id, input.user!.workspaceId!);

      // Deactivate ExternalSource. The name is unique, so with an id this matches at most one row;
      // clients from before per-channel disconnect send none, and could only ever show one channel —
      // honour them while the desk still has a single binding rather than dropping an arbitrary one.
      const matches = await db.externalSource.findMany({
        where: {
          channelId,
          isActive: true,
          sourceType: 'slack-desk',
          ...(slackChannelId && { name: buildSlackDeskSourceName(slackChannelId) }),
        },
        select: { id: true },
        take: 2,
      });
      const source = matches.length === 1 ? matches[0] : undefined;

      if (!source) {
        throw new ContractError(404, { error: 'No active integration found for this channel' });
      }

      await db.externalSource.update({
        where: { id: source.id },
        data: { isActive: false },
      });

      return { message: 'Slack desk disconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error disconnecting Slack desk`, { error });
      throw new ContractError(500, { error: 'Failed to disconnect Slack desk' });
    }
  });

/**
 * GET /api/integrations/slack-desk/users
 * Returns Slack workspace members (cached in Redis for 12 hours).
 * Used by the SlackComposer for @mention support.
 */
const SLACK_USERS_CACHE_PREFIX = 'slack_workspace_users:';
const SLACK_USERS_CACHE_TTL = 43200; // 12 hours

interface SlackUserItem {
  id: string;
  name: string;
  displayName: string;
  avatar: string;
}

export const listSlackUsers = controller(api.integrations.slackDesk.users, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      const cacheKey = `${SLACK_USERS_CACHE_PREFIX}${workspaceId}`;

      // Check Redis cache first
      const cached = await redisService.get(cacheKey);
      if (cached) {
        return { users: JSON.parse(cached) as SlackUserItem[] };
      }

      // Cache miss — fetch from Slack API
      const slackSource = await db.externalSource.findFirst({
        where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true },
      });
      if (!slackSource) {
        throw new ContractError(503, { error: 'Slack is not connected for this workspace' });
      }

      const slackCreds = JSON.parse(decrypt(slackSource.credentials));
      const botToken = slackCreds.botOauthToken;
      if (!botToken) {
        throw new ContractError(503, { error: 'Slack bot token not found' });
      }

      const client = new WebClient(botToken, slackWebClientOptions());
      const users: SlackUserItem[] = [];
      let cursor: string | undefined;

      do {
        const result = await client.users.list({
          limit: 200,
          ...(cursor && { cursor }),
        });

        if (!result.ok) {
          logger.error(`${TAG} Slack users.list failed`, { error: result.error });
          throw new ContractError(502, { error: `Slack API error: ${result.error}` });
        }

        for (const member of result.members || []) {
          // Skip bots, deleted users, and Slackbot
          if (member.deleted || member.is_bot || member.id === 'USLACKBOT') continue;

          users.push({
            id: member.id!,
            name: member.profile?.real_name || member.name || '',
            displayName: member.profile?.display_name || member.profile?.real_name || member.name || '',
            avatar: member.profile?.image_72 || '',
          });
        }

        cursor = result.response_metadata?.next_cursor || undefined;
      } while (cursor);

      // Cache in Redis
      await redisService.set(cacheKey, JSON.stringify(users), SLACK_USERS_CACHE_TTL);

      return { users };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error fetching Slack users`, { error });
      throw new ContractError(500, { error: 'Failed to fetch Slack users' });
    }
  });

export const getChannelSlack = controller(api.integrations.slackDesk.channelSlack, async (input) => {
    try {
      const { channelId } = input.params;
      await authorizeAppDeskManager(channelId, input.user!.id, input.user!.workspaceId!);

      const [sources, pref] = await Promise.all([
        db.externalSource.findMany({
          where: { channelId, sourceType: 'slack-desk', isActive: true },
          select: { id: true, name: true },
        }),
        db.emailChannelPreference.findUnique({
          where: { channelId },
          select: { slackDeskTriggerMode: true },
        }),
      ]);
      return {
        slackChannels: sources.map(s => ({
          sourceId: s.id,
          slackChannelId: extractSlackChannelId(s.name),
        })),
        triggerMode:
          pref?.slackDeskTriggerMode === SlackDeskTriggerMode.MENTION_ONLY
            ? SlackDeskTriggerMode.MENTION_ONLY
            : SlackDeskTriggerMode.ALL_MESSAGES,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error listing desk Slack bindings`, { error });
      throw new ContractError(500, { error: 'Failed to list Slack channels for this desk' });
    }
  });

export const setSlackTriggerMode = controller(api.integrations.slackDesk.triggerMode, async (input) => {
    try {
      const { channelId } = input.params;
      const { triggerMode } = input.body as { triggerMode: SlackDeskTriggerMode };

      await authorizeAppDeskManager(channelId, input.user!.id, input.user!.workspaceId!);

      await db.emailChannelPreference.update({
        where: { channelId },
        data: { slackDeskTriggerMode: triggerMode },
      });

      return { triggerMode };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error updating Slack desk trigger mode`, { error });
      throw new ContractError(500, { error: 'Failed to update trigger mode' });
    }
  });

export const connectChannelSlack = controller(api.integrations.slackDesk.connectChannel, async (input, reply) => {
    try {
      const { channelId } = input.params;
      const { slackChannelId } = input.body as { slackChannelId: string };
      const workspaceId = input.user!.workspaceId!;

      const desk = await authorizeAppDeskManager(channelId, input.user!.id, workspaceId);

      const workspaceSource = await db.externalSource.findFirst({
        where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true },
      });
      if (!workspaceSource) {
        throw new ContractError(503, { error: 'Slack is not connected for this workspace. Please connect Slack first.' });
      }
      const creds = JSON.parse(decrypt(workspaceSource.credentials)) as {
        signingSecret?: string;
        botOauthToken?: string;
      };
      const credentials = encrypt(JSON.stringify({
        signingSecret: creds.signingSecret,
        botOauthToken: creds.botOauthToken,
      }));

      // A desk can hold many Slack channels, but each Slack channel feeds one desk (ingest resolves by name).
      const name = buildSlackDeskSourceName(slackChannelId);
      const clash = await db.externalSource.findFirst({
        where: {
          workspaceId,
          sourceType: 'slack-desk',
          isActive: true,
          name,
          NOT: { channelId },
        },
        select: { name: true },
      });
      if (clash) {
        throw new ContractError(409, { error: 'This Slack channel is already connected to another desk' });
      }

      const source = await db.externalSource.upsert({
        where: { name },
        update: { isActive: true, credentials, channelId, displayName: desk.name },
        create: {
          name,
          sourceType: 'slack-desk',
          displayName: desk.name,
          channelId,
          credentials,
          isActive: true,
          workspaceId,
        },
      });

      reply.status(201);
      return { slackChannel: { sourceId: source.id, slackChannelId } };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error connecting Slack channel to desk`, { error });
      throw new ContractError(500, { error: 'Failed to connect Slack channel' });
    }
  });

