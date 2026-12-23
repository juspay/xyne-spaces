import { v4 as uuidv4 } from 'uuid';
import { ContractError, controller } from '@/framework/api';
import { api, appShortcutFlowJsonTemplate, appShortcutTextTemplate, derive, type UnreadableString } from '@xyne/spec';
import { ConversationParticipation, MessageType } from '@xyne/shared';
import { CommandAccessibility, CommandType } from '@/database/repositories/appCommandRepository';
import { db } from '@/database/client';
import { readRowFacts } from '@/database/readFacts';
import { prepareAppWebhookDispatch } from '@/apps/core/appUrlResolver';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { externalBody, isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { decrypt } from '@/services/encryptionService';
import { logger } from '@/utils/logger';
import { SsrfBlockedError, safeWebhookFetch } from '@/utils/ssrfGuard';
import { WORKFLOW_COMMAND, openWorkflowPicker } from '@/services/workflowChat/adapters/spaces/spacesChatHandlers';
import { appCommandRepository, internal } from '../dashboard.helpers';

/** GET /app-management/channel/:channelId/commands: commands or shortcuts available in a channel (shortcuts carry appName). */
export const listChannelCommands = controller(api.appManagement.channel.commands, async (input) => {
  const { commandType, commandAccessibility } = input.query;
  const filter: { commandType: CommandType; commandAccessibility?: CommandAccessibility } = { commandType: commandType as CommandType };
  if (commandAccessibility && Object.values(CommandAccessibility).includes(commandAccessibility as CommandAccessibility)) {
    filter.commandAccessibility = commandAccessibility as CommandAccessibility;
  }
  try {
    // Shortcuts need appName for the picker UI; commands don't
    return commandType === CommandType.SHORTCUT
      ? await appCommandRepository.findByChannelIdWithAppName(input.params.channelId, filter)
      : await appCommandRepository.findByChannelId(input.params.channelId, filter);
  } catch (error) {
    throw internal(error, '[COMMANDS] getChannelCommands error:');
  }
});

// ─── Dispatch ───────────────────────────────────────────────────────────────

/**
 * Insert a SYSTEM message visible only to `userId` explaining that a command or shortcut failed.
 *
 * - Thread context (conversationId provided): inserts directly into that thread.
 * - Channel context (no conversationId): creates a brand-new conversation so the
 *   notice appears in the channel feed — same pattern as "user_not_in_channel" notices.
 */
async function sendErrorNotice(opts: {
  channelId: string;
  conversationId: string | null | undefined;
  userId: string;       // viewer — who the message is visible to
  appUserId: string;    // sender — the app's bot user
  commandType: CommandType;
  identifier: string;   // commandName for COMMAND, callbackId for SHORTCUT
  reason: string;
  workspaceId: string;
}): Promise<void> {
  const { channelId, userId, appUserId, commandType, identifier, reason, workspaceId } = opts;
  const { conversationId } = opts;
  const now = Date.now();

  const label = commandType === CommandType.COMMAND ? `/${identifier}` : identifier;
  const content = `<p>⚠️ ${commandType === CommandType.COMMAND ? 'Command' : 'Shortcut'} <strong>${label}</strong> failed: ${reason}. Only you can see this message.</p>`;
  const metadataSubtype = commandType === CommandType.COMMAND ? 'command_error' : 'shortcut_error';

  try {
    if (conversationId) {
      await db.message.create({
        data: {
          conversationId,
          senderId: appUserId,
          content,
          msgType: MessageType.SYSTEM,
          hasAttachment: false,
          edited: false,
          isDeleted: false,
          showInChannel: false,
          isSent: true,
          visibleTo: userId,
          metadata: { messageSubtype: metadataSubtype, identifier },
          workspaceId,
        },
      });
    } else {
      // Channel-level — create a new conversation so it appears in the channel feed
      const newConversationId = uuidv4();
      const messageId = uuidv4();

      await db.conversation.create({
        data: {
          conversationId: newConversationId,
          channelId,
          createdBy: appUserId,
          initialMessageId: messageId,
          lastActivityAt: new Date(now),
          replyCount: 0,
          pinned: false,
          createdAt: new Date(now),
          workspaceId } });

      await db.message.create({
        data: {
          messageId,
          conversationId: newConversationId,
          senderId: appUserId,
          content,
          msgType: MessageType.SYSTEM,
          hasAttachment: false,
          edited: false,
          isDeleted: false,
          showInChannel: false,
          isSent: true,
          createdAt: new Date(now),
          visibleTo: userId,
          metadata: { messageSubtype: metadataSubtype, identifier },
          workspaceId } });

      // Add the requesting user as conversation participant so they see the notice
      await db.conversationParticipant.create({
        data: {
          id: uuidv4(),
          conversationId: newConversationId,
          userId,
          participationType: ConversationParticipation.AUTHOR,
          isSubscribed: true,
          joinedAt: new Date(now),
          channelId,
          workspaceId } });
    }
  } catch (err) {
    logger.error('[COMMAND-DISPATCH] Failed to send error notice', err);
  }
}

/**
 * A message shortcut's FlowJSON, as a sealed JSON text (appShortcutFlowJson); null when the
 * message is not a flow message. Whether the composed text is empty is a fact of it.
 */
async function shortcutFlowJson(content: UnreadableString, workspaceId: string): Promise<UnreadableString | null> {
  const composed = await composeSafe({ template: appShortcutFlowJsonTemplate, inputs: { content } }, { workspaceId });
  if (composed.unchanged) return null;
  const facts = await readRowFacts('Message', { content: composed.value }, { content: { textIsEmpty: derive.textIsEmpty } }, workspaceId);
  return facts.content?.textIsEmpty === false ? composed.value : null;
}

/**
 * POST /app-management/channel/:channelId/command: dispatch a command or shortcut, called when the
 * user triggers it. A request that breaks the contract is answered 400 `{ error: 'Validation error',
 * details }` (no `code`), as before.
 *
 * Payload sent to app webhook:
 * {
 *   actionId: commandName,
 *   type: "command" | "shortcut" | "message_shortcut",
 *   values: { text: "..." },
 *   context: { channelId, conversationId, userId, flowJSON? }
 * }
 */
export const dispatchChannelCommand = controller(
  api.appManagement.channel.command,
  { invalidRequest: (issues) => new ContractError(400, { error: 'Validation error', details: issues }) },
  async (input) => {
    const { channelId } = input.params;
    const { commandName, conversationId, messageId } = input.body;
    const commandType = input.body.commandType as CommandType;
    const text = input.body.text ?? input.body.messageText ?? '';
    const userId = input.user?.id ?? null;

    try {
      const match = await appCommandRepository.findCommandWithInstalledApp(
        channelId,
        commandName,
        commandType,
      );

      if (!match) {
        if (userId) {
          await sendErrorNotice({
            channelId,
            conversationId,
            userId,
            appUserId: userId,
            commandType,
            identifier: commandName,
            reason: `${commandType === CommandType.COMMAND ? 'command' : 'shortcut'} not found in this channel`,
            workspaceId: input.user!.workspaceId,
          });
        }
        throw new ContractError(404, {
          error: `${commandType === CommandType.COMMAND ? `Command "/${commandName}"` : `Shortcut "${commandName}"`} not found in this channel`,
          code: commandType === CommandType.COMMAND ? 'COMMAND_NOT_FOUND' : 'SHORTCUT_NOT_FOUND',
        });
      }

      // Answered by Spaces itself, not the app's webhook.
      if (userId && commandType === CommandType.COMMAND && commandName === WORKFLOW_COMMAND) {
        await openWorkflowPicker({ userId, workspaceId: input.user!.workspaceId }, channelId, match);
        return { message: 'Command dispatched' as const };
      }

      if (!match.webhookUrl) {
        if (userId) {
          await sendErrorNotice({
            channelId,
            conversationId,
            userId,
            appUserId: match.appUserId,
            commandType,
            identifier: commandName,
            reason: 'app is not configured (no webhook URL set)',
            workspaceId: input.user!.workspaceId });
        }
        throw new ContractError(400, {
          error: `App for ${commandType === CommandType.COMMAND ? `command "/${commandName}"` : `shortcut "${commandName}"`} has no webhook URL configured`,
          code: 'APP_NOT_CONFIGURED',
        });
      }

      // Determine the event type for the webhook header + payload
      let eventType: string;
      if (commandType === CommandType.SHORTCUT) {
        eventType =
          match.command.commandAccessibility === CommandAccessibility.MESSAGE
            ? 'message_shortcut'
            : 'shortcut';
      } else {
        eventType = 'command';
      }

      const workspaceId = input.user!.workspaceId;

      // Build payload values and context. The message a shortcut acts on is sealed: its text and
      // FlowJSON go out as sealed values (whole JSON values the egress gateway opens).
      let payloadValues: Record<string, unknown> = { text };
      const contextPayload: Record<string, unknown> = {
        channelId,
        conversationId: conversationId ?? null,
        userId,
        messageId: messageId ?? null,
      };

      // For message shortcuts, fetch the target message and either send its
      // flowJSON (if it is a flow message) or resolved text with mentions.
      if (
        commandType === CommandType.SHORTCUT &&
        messageId &&
        eventType === 'message_shortcut'
      ) {
        try {
          const message = await db.message.findUnique({
            where: { messageId },
            select: { content: true },
          });

          const flowJSON = message?.content ? await shortcutFlowJson(message.content, workspaceId) : null;
          if (flowJSON) {
            payloadValues = { text: '' };
            // FlowJSON as JSON text (a sealed value is one whole string), not an object.
            contextPayload.flowJSON = flowJSON;
          } else if (message?.content) {
            const resolved = await composeSafe(
              { template: appShortcutTextTemplate, inputs: { content: message.content } },
              { workspaceId },
            );
            payloadValues = { text: resolved.unchanged ? '' : resolved.value };
            contextPayload.flowJSON = null;
          } else {
            contextPayload.flowJSON = null;
          }
        } catch (err) {
          logger.error(
            '[COMMAND-DISPATCH] Failed to fetch message for shortcut',
            err,
          );
          contextPayload.flowJSON = null;
        }
      } else {
        // Commands and global shortcuts always get flowJSON: null
        contextPayload.flowJSON = null;
      }

      const payload = {
        actionId: commandName,
        type: eventType,
        values: payloadValues,
        context: contextPayload,
      };

      logger.info('[COMMAND-DISPATCH] Calling app webhook', {
        appId: match.appId,
        commandName,
        commandType,
        channelId,
        eventType,
      });

      // Resolve INTERNAL apps to their in-cluster pod URL; EXTERNAL apps go through the SSRF guard.
      const dispatchHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Xyne-Event': eventType,
      };
      let dispatchUrl: string;
      let dispatchIsInternal = false;
      try {
        const prepared = await prepareAppWebhookDispatch(match.webhookUrl, dispatchHeaders);
        dispatchUrl = prepared.url;
        dispatchIsInternal = prepared.isInternal;
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          logger.warn('[COMMAND-DISPATCH] Blocked SSRF-unsafe webhook URL', {
            appId: match.appId,
            reason: err.message,
          });
        } else {
          logger.error('[COMMAND-DISPATCH] Could not resolve app webhook URL', {
            appId: match.appId,
            error: err,
          });
        }
        throw new Error('App webhook URL is not allowed');
      }

      // Internal = trusted-config pod URL (plain client); external = user-supplied,
      // so validate + pin the connection (rebinding-safe).
      // Sealed values go out as the values they hold (externalBody): ciphertext the egress gateway
      // opens, or the text when nothing is encrypted. With the gateway on, external apps get the
      // command through it (as app events do, eventSubscriptionUtils); in-cluster apps stay direct.
      let appStatus: number;
      let errorBody = '';
      if (isEgressGatewayOn() && !dispatchIsInternal) {
        const app = await db.apps.findUnique({ where: { id: match.appId }, select: { signingSecret: true } });
        if (!app?.signingSecret) throw new Error('App has no signing secret');
        const delivered = await sendExternal({
          target: { type: 'webhook', url: dispatchUrl, signingSecret: decrypt(app.signingSecret) },
          direct: { url: dispatchUrl, headers: dispatchHeaders },
          body: payload,
          workspaceId,
          timeoutMs: 30_000,
          operation: 'app-command-dispatch',
        });
        // The app's answer comes back encrypted for the backend's lane: only its status is read.
        appStatus = delivered.status;
      } else {
        const dispatchInit: RequestInit = {
          method: 'POST',
          headers: dispatchHeaders,
          body: externalBody(payload),
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
        };
        const appResponse = dispatchIsInternal
          ? await fetch(dispatchUrl, dispatchInit)
          : await safeWebhookFetch(dispatchUrl, dispatchInit);
        appStatus = appResponse.status;
        if (!appResponse.ok) errorBody = await appResponse.text().catch(() => 'unknown error');
      }

      if (appStatus < 200 || appStatus >= 300) {
        logger.error('[COMMAND-DISPATCH] App webhook returned error', {
          status: appStatus,
          bodyChars: errorBody.length,
        });
        if (userId) {
          await sendErrorNotice({
            channelId,
            conversationId,
            userId,
            appUserId: match.appUserId,
            commandType,
            identifier: commandName,
            reason: `the app returned an error (HTTP ${appStatus})`,
            workspaceId: input.user!.workspaceId });
        }
        throw new ContractError(502, { error: `App backend error ${appStatus}` });
      }

      return { message: commandType === CommandType.COMMAND ? ('Command dispatched' as const) : ('Shortcut dispatched' as const) };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof Error && error.name === 'TimeoutError') {
        if (userId) {
          await sendErrorNotice({
            channelId,
            conversationId,
            userId,
            appUserId: userId,
            commandType,
            identifier: commandName,
            reason: 'the app took too long to respond',
            workspaceId: input.user!.workspaceId });
        }
        throw new ContractError(504, { error: 'App backend timed out' });
      }
      logger.error('[COMMAND-DISPATCH] Unexpected error:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  },
);
