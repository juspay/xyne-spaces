import type { Response } from 'express';
import { z } from 'zod';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import { findOrCreateConversation } from '@/apps/core/conversationUtils';
import { createTicketWithConversation } from '@/apps/core/ticketutils';
import { SlackBlockKitParser } from '@/integrations/adapters/slack-webhook-tickets/utils/slackBlockKitParser';
import { resolveSlackMessageParts } from '@/integrations/adapters/slack-webhook-tickets/utils/slackUtils';
import { MessageType, AppIncomingWebhookAction, validateFlowDefinition, flowFallbackLabel } from '@xyne/shared';
import { encodeHtmlAttr } from '@/utils/contentUtils';
import type { FlowDefinition } from '@xyne/shared';
import { config } from '@/config/env';
import {
  buildSentinelRawFallbackMessage,
  buildSentinelRawFallbackTicketDescription,
  buildSentinelRawFallbackTicketText,
  createEmptySentinelNormalizedPayload,
  formatSentinelOneMessage,
  formatSentinelOneTicketDescription,
  formatSentinelOneTicketText,
  parseExactSentinelPayload,
} from '@/apps/controllers/sentinelWebhookParser';
import {
  buildAmazonSnsFlow,
  buildSubscriptionConfirmationFlow,
  buildUnsubscribeConfirmationFlow,
  parseSnsMessage,
} from '@/apps/controllers/amazonSnsWebhookParser';
import type { SnsEnvelope } from '@/apps/controllers/amazonSnsWebhookParser';
import { buildPingdomFlow, normalizePingdom, parsePingdomPayload } from '@/apps/controllers/pingdomWebhookParser';
import { buildGcpFlow, normalizeGcp, parseGcpPayload } from '@/apps/controllers/gcpWebhookParser';
import {
  buildHubspotFlow,
  hubspotEventDedupKey,
  isSkippedChangeSource,
  normalizeHubspotEvent,
} from '@/apps/controllers/hubspotWebhookParser';
import type { HubspotWebhookEvent } from '@/apps/controllers/hubspotWebhookParser';
import { CacheManager } from '@/utils/cacheManager';
import type { WebhookContext } from '@/apps/controllers/incomingWebhookController';
import { db } from '@/database/client';
import { asSystem, asService, rawQuery } from './base';
import type { BoardMetadata } from '@xyne/shared';
import { ticketService } from '@/services/ticketService';
import { ticketAssignmentService, primaryUserIdOf } from '@/services/ticketAssignmentService';
import { evaluateAssignmentRule } from '@/utils/assignmentEngine';
import { syncUserWorkload } from '@/utils/workloadUtils';

/**
 * Relocated from apps/controllers/appController.ts's promoteApp. Promotion is authorised by org
 * ownership (checked by the caller before this runs), not by who created the app. The app row
 * carries its creating workspace's id, which for a sibling workspace in the same org is not the
 * caller's — so neither the creator predicate nor workspace scope would match it.
 */
export function promoteAppToGlobal(appId: string) {
  return asSystem(
    ['Apps'],
    'app row carries its creating workspace\'s id, not necessarily the caller\'s — org ownership is already checked by the caller',
    () => repositories.apps.update(appId, { scope: 'GLOBAL' }),
  );
}

const blockKitParser = new SlackBlockKitParser();

const IncomingWebhookBodySchema = z.object({
  text: z.string().optional(),
  blocks: z.array(z.any()).optional(),
  attachments: z.array(z.any()).optional(),
  conversationId: z.string().optional(),
}).refine(
  (data) =>
    !!data.text ||
    (data.blocks && data.blocks.length > 0) ||
    (data.attachments && data.attachments.length > 0),
  {
    message: 'text, blocks, or attachments is required',
    path: ['text'],
  },
);

function encodeFlowContent(flow: FlowDefinition): string | null {
  const result = validateFlowDefinition(flow);
  if (!result.success) {
    logger.warn('[Incoming-Webhook] Built an invalid flow definition', {
      issues: result.error.issues,
    });
    return null;
  }

  const escapedJSON = JSON.stringify(result.data).replace(/"/g, '&quot;');
  return `<div data-flow-json="${escapedJSON}">${encodeHtmlAttr(flowFallbackLabel(result.data))}</div>`;
}

/**
 * Relocated from apps/core/appUtils' installApp. The write is atomic (COALESCE) so concurrent
 * first-installs cannot generate competing secrets: only the first writer sets it and every
 * caller reads back the persisted (winning) value. Statement unchanged.
 */
export async function claimAppSigningSecret(appId: string, fresh: string) {
  return rawQuery(
    ['Apps'],
    'app install: atomic COALESCE claim of the per-app signing secret so concurrent first-installs cannot generate competing secrets',
    () => db.$queryRaw<{ signingSecret: string | null }[]>`
        UPDATE apps SET "signingSecret" = COALESCE("signingSecret", ${fresh})
        WHERE id = ${appId} RETURNING "signingSecret"`,
  );
}

/**
 * Relocated from apps/middelware/channelValidation.ts's resolveBotDmChannelId. Opening a bot's
 * DM is work done on behalf of the workspace, not by a member on their own behalf: under the
 * request's own `user` actor ChannelsACL rejects the create, and ChannelParticipantsACL then
 * refuses to let the bot add the human to a brand-new private channel it isn't yet a member of.
 * The caller's channel and user lookups stay under the request's own actor, so workspace scoping
 * still decides what this app may address.
 */
export async function openBotDmForUser(botUserId: string, workspaceId: string, targetUserId: string) {
  const { unifiedDMService } = await import('@/bots/unified/services/unified-dm-service');
  return asService(
    ['Channel', 'ChannelParticipant'],
    'bot DM open: the per-table ACLs refuse a member-actor create of a new private channel the bot is not yet in',
    botUserId,
    workspaceId,
    () => unifiedDMService.getOrCreateBotDM(targetUserId, botUserId, workspaceId),
  );
}

/**
 * Relocated from apps/controllers/incomingWebhookController.ts's handleSlackIncoming. Slack incoming webhook: posts the parsed Slack message into the webhook's channel.
 * Unauthenticated webhook — no req.user, so an explicit tenant scope is opened from the validated
 * :workspaceId URL param so the workspaceId stamper fills downstream writes.
 */
export function processSlackIncoming(context: WebhookContext, res: Response): Promise<void> {
  return asService(
    ['Conversation', 'Message', 'Ticket', 'Channel'],
    'unauthenticated incoming webhook: no req.user, scope opened from the validated :workspaceId URL param',
    'incoming-webhook',
    context.workspaceId,
    async () => {
      const bodyResult = IncomingWebhookBodySchema.safeParse(context.body);
      if (!bodyResult.success) {
        logger.warn('[Incoming-Webhook] Invalid incoming webhook body', {
          workspaceId: context.workspaceId,
          appId: context.appId,
          issues: bodyResult.error.issues,
        });
        res.status(400).send('no_text');
        return;
      }

      const { text, blocks, attachments, conversationId } = bodyResult.data;

      const resolvedMessageParts = await resolveSlackMessageParts({
        text,
        blocks,
        attachments,
      }, config.slackBotToken, context.workspaceId);

      const content = blockKitParser.parse({
        text: resolvedMessageParts.text,
        blocks: resolvedMessageParts.blocks,
        attachments: resolvedMessageParts.attachments,
      });

      // Post the message to the channel
      await findOrCreateConversation(
        context.channelId,
        context.installedApp.userId,
        content,
        false,
        conversationId,
        undefined,
        MessageType.BOT,
        {},
      );

      res.status(200).send('ok');
    },
  );
}

/**
 * Relocated from apps/controllers/incomingWebhookController.ts's handleSentinelIncoming. SentinelOne incoming webhook: creates a ticket or posts a message for the threat payload.
 * Unauthenticated webhook — no req.user, so an explicit tenant scope is opened from the validated
 * :workspaceId URL param so the workspaceId stamper fills downstream writes.
 */
export function processSentinelIncoming(context: WebhookContext, res: Response): Promise<void> {
  return asService(
    ['Conversation', 'Message', 'Ticket', 'Channel'],
    'unauthenticated incoming webhook: no req.user, scope opened from the validated :workspaceId URL param',
    'incoming-webhook',
    context.workspaceId,
    async () => {
      const payload = parseExactSentinelPayload(context.body);
      const webhookAction =
        (context.webhook.action as AppIncomingWebhookAction | undefined) ??
        AppIncomingWebhookAction.MESSAGE;

      if (webhookAction === AppIncomingWebhookAction.TICKET) {
        if (!context.webhook.boardId) {
          logger.warn('[Incoming-Webhook] Ticket webhook missing boardId', {
            webhookId: context.webhook.id,
            installedAppId: context.installedApp.id,
          });
          res.status(400).send('invalid_payload');
          return;
        }

        const board = await repositories.boards.findById(context.webhook.boardId);
        if (!board) {
          logger.warn('[Incoming-Webhook] Invalid board configuration for ticket webhook', {
            webhookId: context.webhook.id,
            boardId: context.webhook.boardId,
            channelId: context.channelId,
          });
          res.status(400).send('invalid_payload');
          return;
        }

        const normalizedPayload = payload ?? createEmptySentinelNormalizedPayload();
        const result = await createTicketWithConversation({
          title: payload ? payload.threatName || 'Unknown threat' : 'SentinelOne webhook received',
          description: payload
            ? formatSentinelOneTicketDescription(payload)
            : buildSentinelRawFallbackTicketDescription(context.body),
          projectId: board.projectId,
          boardId: board.id,
          channelId: context.channelId,
          userId: context.installedApp.userId,
          text: payload
            ? formatSentinelOneTicketText(normalizedPayload)
            : buildSentinelRawFallbackTicketText(),
        });

        res.status(201).json(result);
        return;
      }

      const content = payload
        ? formatSentinelOneMessage(payload)
        : buildSentinelRawFallbackMessage(
            context.body,
            createEmptySentinelNormalizedPayload(),
          );

      await findOrCreateConversation(
        context.channelId,
        context.installedApp.userId,
        content,
        false,
        undefined,
        undefined,
        MessageType.BOT,
        {},
      );

      res.status(200).send('ok');
    },
  );
}

/**
 * Relocated from apps/controllers/incomingWebhookController.ts's handleAmazonSnsIncoming. Amazon SNS incoming webhook: posts the SNS notification/confirmation flow into the channel.
 * Unauthenticated webhook — no req.user, so an explicit tenant scope is opened from the validated
 * :workspaceId URL param so the workspaceId stamper fills downstream writes.
 */
export function processAmazonSnsIncoming(context: WebhookContext, res: Response, envelope: SnsEnvelope): Promise<void> {
  return asService(
    ['Conversation', 'Message', 'Ticket', 'Channel'],
    'unauthenticated incoming webhook: no req.user, scope opened from the validated :workspaceId URL param',
    'incoming-webhook',
    context.workspaceId,
    async () => {
      let flow: FlowDefinition;
      switch (envelope.Type) {
        case 'SubscriptionConfirmation':
          // SNS delivers nothing until SubscribeURL is visited. Post the link
          // and let an admin click it rather than fetching it server-side.
          logger.info('[Incoming-Webhook] SNS subscription confirmation received', {
            workspaceId: context.workspaceId,
            topicArn: envelope.TopicArn,
          });
          flow = buildSubscriptionConfirmationFlow(envelope);
          break;
        case 'UnsubscribeConfirmation':
          logger.info('[Incoming-Webhook] SNS unsubscribe confirmation received', {
            workspaceId: context.workspaceId,
            topicArn: envelope.TopicArn,
          });
          flow = buildUnsubscribeConfirmationFlow(envelope);
          break;
        default:
          flow = buildAmazonSnsFlow(parseSnsMessage(envelope));
          break;
      }

      const content = encodeFlowContent(flow);
      if (!content) {
        res.status(400).send('invalid_payload');
        return;
      }

      await findOrCreateConversation(
        context.channelId,
        context.installedApp.userId,
        content,
        false,
        undefined,
        undefined,
        MessageType.BOT,
        {},
      );

      res.status(200).send('ok');
    },
  );
}

/**
 * Relocated from apps/controllers/incomingWebhookController.ts's handlePingdomIncoming. Pingdom incoming webhook: posts the Pingdom check flow into the channel.
 * Unauthenticated webhook — no req.user, so an explicit tenant scope is opened from the validated
 * :workspaceId URL param so the workspaceId stamper fills downstream writes.
 */
export function processPingdomIncoming(context: WebhookContext, res: Response, payload: NonNullable<ReturnType<typeof parsePingdomPayload>>): Promise<void> {
  return asService(
    ['Conversation', 'Message', 'Ticket', 'Channel'],
    'unauthenticated incoming webhook: no req.user, scope opened from the validated :workspaceId URL param',
    'incoming-webhook',
    context.workspaceId,
    async () => {
      const content = encodeFlowContent(buildPingdomFlow(normalizePingdom(payload)));
      if (!content) {
        res.status(400).send('invalid_payload');
        return;
      }

      await findOrCreateConversation(
        context.channelId,
        context.installedApp.userId,
        content,
        false,
        undefined,
        undefined,
        MessageType.BOT,
        {},
      );

      res.status(200).send('ok');
    },
  );
}

/**
 * Events already posted, keyed `hubspot:<webhookId>:<subscriptionId>:<eventId>`.
 *
 * HubSpot redelivers a failed batch up to ten times across 24 hours carrying the
 * same `eventId`, so the TTL matches that window — past it, no redelivery is
 * possible and the entry is dead weight.
 *
 * In-memory, so the guarantee is per-process: several backend instances behind a
 * load balancer can each post the same event once. Closing that needs a shared
 * store (the notification-service Redis client, or a table keyed on the dedup
 * key); until then this is the only incoming-webhook type for which duplicate
 * delivery is normal rather than exceptional, which is why it is deduped at all.
 */
const hubspotPostedEvents = new CacheManager(24 * 60 * 60);

/**
 * HubSpot incoming webhook: posts one card per CRM change event into the channel.
 * Unauthenticated webhook — no req.user, so an explicit tenant scope is opened from the validated
 * :workspaceId URL param so the workspaceId stamper fills downstream writes.
 *
 * Takes no `res`, unlike every sibling here: the caller has already replied 200
 * before this runs, because HubSpot counts a response slower than five seconds as
 * a failure. Nothing in here can change the response, so per-event failures are
 * logged and the rest of the batch continues.
 */
export function processHubspotIncoming(
  context: WebhookContext,
  events: HubspotWebhookEvent[],
): Promise<void> {
  return asService(
    ['Conversation', 'Message', 'Ticket', 'Channel'],
    'unauthenticated incoming webhook: no req.user, scope opened from the validated :workspaceId URL param',
    'incoming-webhook',
    context.workspaceId,
    async () => {
      for (const event of events) {
        const dedupKey = hubspotEventDedupKey(event);
        const cacheKey = `hubspot:${context.webhook.id}:${dedupKey}`;

        if (hubspotPostedEvents.has(cacheKey)) {
          logger.info('[Incoming-Webhook] Skipping HubSpot event already posted', {
            workspaceId: context.workspaceId,
            webhookId: context.webhook.id,
            dedupKey,
            attemptNumber: event.attemptNumber,
          });
          continue;
        }

        // Breeze enrichment and CSV imports fire one event per property per
        // record, so they would bury the channel. See DEFAULT_SKIPPED_CHANGE_SOURCES.
        if (isSkippedChangeSource(event)) {
          logger.info('[Incoming-Webhook] Skipping HubSpot event by change source', {
            workspaceId: context.workspaceId,
            webhookId: context.webhook.id,
            dedupKey,
            changeSource: event.changeSource,
          });
          continue;
        }

        const content = encodeFlowContent(buildHubspotFlow(normalizeHubspotEvent(event)));
        if (!content) {
          continue;
        }

        try {
          await findOrCreateConversation(
            context.channelId,
            context.installedApp.userId,
            content,
            false,
            undefined,
            undefined,
            MessageType.BOT,
            {},
          );
          // Marked only after a successful post, so a failed one stays replayable
          // rather than being suppressed for the next 24 hours.
          hubspotPostedEvents.set(cacheKey, true);
        } catch (error) {
          logger.error('[Incoming-Webhook] Failed to post a HubSpot event; continuing the batch', {
            workspaceId: context.workspaceId,
            webhookId: context.webhook.id,
            dedupKey,
            error,
          });
        }
      }
    },
  );
}

/**
 * Relocated from apps/controllers/incomingWebhookController.ts's handleGcpIncoming. GCP Monitoring incoming webhook: posts the incident flow into the channel.
 * Unauthenticated webhook — no req.user, so an explicit tenant scope is opened from the validated
 * :workspaceId URL param so the workspaceId stamper fills downstream writes.
 */
export function processGcpIncoming(context: WebhookContext, res: Response, payload: NonNullable<ReturnType<typeof parseGcpPayload>>): Promise<void> {
  return asService(
    ['Conversation', 'Message', 'Ticket', 'Channel'],
    'unauthenticated incoming webhook: no req.user, scope opened from the validated :workspaceId URL param',
    'incoming-webhook',
    context.workspaceId,
    async () => {
      const content = encodeFlowContent(buildGcpFlow(normalizeGcp(payload)));
      if (!content) {
        res.status(400).send('invalid_payload');
        return;
      }

      await findOrCreateConversation(
        context.channelId,
        context.installedApp.userId,
        content,
        false,
        undefined,
        undefined,
        MessageType.BOT,
        {},
      );

      res.status(200).send('ok');
    },
  );
}

/**
 * Relocated from apps/controllers/ticketController.ts's appDeskInbound. Applies an app-supplied
 * group and/or assignee to the ticket the app just created; a group without an assignee picks the
 * person by the board's assignment rule, as updateTicket does. The writes refresh the members'
 * workload, and UserWorkloadMappingsACL refuses that to anyone outside the group, which an app's
 * bot user always is. The assignee and group were resolved under the request's own actor first,
 * so workspace scoping still decides who the app may assign.
 */
export function applyAppDeskInboundAssignment(params: {
  ticket: { id: string; boardId: string; projectId: string; channelId: string | null };
  botUserId: string;
  workspaceId: string;
  assigneeId: string | undefined;
  groupId: string | undefined;
}): Promise<void> {
  const { ticket, botUserId, workspaceId, assigneeId, groupId } = params;
  return asService(
    ['Ticket', 'TicketAssignment', 'UserWorkloadMapping'],
    'app desk inbound assignment: the workload ACL refuses writes by a non-member, and an app bot is never a group member',
    botUserId,
    workspaceId,
    async () => {
      if (groupId) await ticketService.asignUserGroupToTicket(ticket.id, botUserId, groupId);

      if (assigneeId) {
        await ticketService.updateTicketAssignee(ticket.id, botUserId, assigneeId);
      } else if (groupId) {
        const boardRow = await db.board.findUnique({
          where: { id: ticket.boardId },
          select: { metadata: true },
        });
        const boardMetadata = boardRow?.metadata as BoardMetadata | undefined;

        if (
          (Array.isArray(boardMetadata?.assignmentRoles) && boardMetadata!.assignmentRoles!.length > 0)
          || boardMetadata?.fullRoleAssignment === true
        ) {
          const fullRoles = await ticketAssignmentService.assignFullRolesToTicket({
            ticketId: ticket.id,
            userGroupId: groupId,
            boardId: ticket.boardId,
            createdBy: botUserId,
            projectId: ticket.projectId,
            channelId: ticket.channelId,
          });
          const primaryUserId = primaryUserIdOf(fullRoles);
          if (primaryUserId) await ticketService.updateTicketAssignee(ticket.id, botUserId, primaryUserId);
        } else {
          const assignmentResult = await evaluateAssignmentRule(
            groupId,
            ticket.boardId,
            undefined,
            undefined,
            ticket.projectId,
            ticket.channelId,
          );
          if (assignmentResult.assignedUserId) {
            await ticketService.updateTicketAssignee(ticket.id, botUserId, assignmentResult.assignedUserId);
          }
        }
      }

      // Role-slot holders are synced inside assignFullRolesToTicket.
      const current = await db.ticket.findUnique({
        where: { id: ticket.id },
        select: { assignedTo: true, userGroupId: true, boardId: true },
      });
      if (current?.assignedTo && current.userGroupId && current.boardId) {
        await syncUserWorkload(current.assignedTo, current.userGroupId, current.boardId, botUserId);
      }
    },
  );
}
