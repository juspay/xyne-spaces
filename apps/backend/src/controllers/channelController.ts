import { Request, Response } from 'express';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import {
  buildSlackDeskSourceName } from '../integrations/core/deskSources';
import { ChannelRepository, CreateChannelInput } from '../database/repositories/channelRepository';
import { ChannelParticipantRepository } from '../database/repositories/channelParticipantRepository';
import { ConversationRepository, CreateConversationInput } from '../database/repositories/conversationRepository';
import { MessageRepository, CreateMessageInput } from '../database/repositories/messageRepository';
import { MessageAttachmentRepository } from '../database/repositories/messageAttachmentRepository';
import { UserRepository } from '../database/repositories/users';
import { ProjectRepository } from '../database/repositories/projectRepository';
import { v4 as uuidv4 } from 'uuid';
import { dlAddressesFor } from '@/services/dlResolver';
import {
  derive,
  forwardedMessageTemplate,
  UnreadableString,
  ChannelScopeType,
  ChannelVisibility,
  MessageType,
  DeskType,
  EmailMergeMode,
  AppPermissionStatus,
  AppPermissionType,
  ActivityClassification,
  ActivityClassificationJobType, ChannelType, ChannelRole,
  api,
  normalizeHistoryScope,
  type AddGroupDmParticipantsRequest,
  type AddGroupDmParticipantsResponse,
} from '@xyne/shared';
import '../types/express'; // Import to enable Express types augmentation
import { unreadService } from '../services/unreadService';
import { redisService } from '../services/redisService';
import { notificationService } from '../services/notificationService';
import { ChannelParticipantsSideEffectHandler } from '../zero/side-effects/tables/channel-participants-handler';
import { handleUnreadCount } from '@/zero/utils/unreadCountUtlis';
import {
  CreateChannelResponse } from '../api/types/ChannelTypes';
import { openForSocket, websocketService } from '../services/websocketService';
import { composeSafe } from '@/services/encryption/compose';
import { readRowFacts } from '@/database/readFacts';
import { createChannelCreatedActivity } from '../utils/channelActivityUtils';
import { ChannelUserStatusRepository } from '@/database/repositories/channelUserStatusRepository';
import { EmailChannelPreferenceRepository } from '@/database/repositories/emailChannelPreferenceRepository';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { userActivityTrackingService } from '@/services/userActivityTrackingService';
import { vespaQueue } from '@/queues/vespaQueue';
import { channelSchema } from '@/vespa/src/types';
import { db } from '@/database/client';
import { NAMESPACE } from '@/vespa/vespaConfig';
import {logger} from '@/utils/logger';
import { messageMetadataService } from '@/services/messageMetadataService';
import { extractAllUsersForNotification, extractSpecialMentions, getChannelParticipantsForMention, getOnlineChannelParticipants } from '@/utils/mentionUtils';
import { mentionActivities, mentionRecipients, notifyMentioned } from '@/zero/side-effects/tables/mention-delivery';
import { formatDmChannelName } from '@/zero/side-effects/tables/messages-handler';
import { activityService } from '@/services/activity/activityService';
import { encrypt, decrypt } from '@/services/encryptionService';
import { canManageApps, findInstalledApp, linkChannelsDesk } from '@/channelsDesk/admin';
import { channelsDeskOf } from '@/channelsDesk/desk';

import { ensureDmConversationAuthorParticipant } from '@/utils/dmConversationParticipants';
import { groupDmParticipantService } from '@/services/groupDmParticipantService';
import { AppError } from '@/middleware/errorHandler';
import { ContractError, callTyped, controller } from '@/framework/api';
import { callConnectionService } from '@/services/telephony/callConnectionService';
import { CallConfigError } from '@/services/telephony/callProvider';
import { deskCallSettingsService } from '@/services/telephony/deskCallSettingsService';
import type { DbUser } from '@/database/db';
import { Prisma } from '@prisma/client';
import { AttachmentEntityType } from '@xyne/shared';

/** The new-DM route's 400 when `participantIds` is missing or empty. */
const DM_PARTICIPANTS_REQUIRED = {
  error: 'participantIds array is required and cannot be empty',
  details: 'Provide at least one participant ID',
};

export class ChannelController {
  channelRepository: ChannelRepository;
  private channelParticipantRepository: ChannelParticipantRepository;
  private conversationRepository: ConversationRepository;
  private messageRepository: MessageRepository;
  private messageAttachmentRepository: MessageAttachmentRepository;
  private userRepository: UserRepository;
  private channelUserStatusRepository: ChannelUserStatusRepository;
  private projectRepository: ProjectRepository;
  private emailChannelPreferenceRepository: EmailChannelPreferenceRepository;
  private externalSourceRepository: ExternalSourceRepository;

  constructor() {
    this.channelRepository = new ChannelRepository();
    this.channelParticipantRepository = new ChannelParticipantRepository();
    this.conversationRepository = new ConversationRepository();
    this.messageRepository = new MessageRepository();
    this.messageAttachmentRepository = new MessageAttachmentRepository();
    this.userRepository = new UserRepository();
    this.channelUserStatusRepository = new ChannelUserStatusRepository();
    this.projectRepository = new ProjectRepository();
    this.emailChannelPreferenceRepository = new EmailChannelPreferenceRepository();
    this.externalSourceRepository = new ExternalSourceRepository();
  }

  // Helper method to get user info
  private async getUserInfo(userId: string) {
    try {
      const user = await this.userRepository.findById(userId);
      if (user) {
        return {
          id: user.id,
          name: user.name,
          displayName: user.displayName,
          email: user.email,
          picture: user.picture
        };
      }
    } catch (error) {
      logger.warn(`Failed to lookup user ${userId}:`, error);
    }

    return {
      id: userId,
      name: 'User',
      email: 'user@example.com',
      picture: undefined
    };
  }

  // Helper method to send system message for added/removed participants
  async sendAddAndRemoveParticipantsSystemMessage(
    channelId: string,
    newParticipants: Array<{ userId: string; userName: string }>,
    authData: { id: string; name: string },
    operationType:
      | 'participants_added'
      | 'participants_removed'
      | 'conversation_moved_source'
      | 'conversation_moved_target',
    options: { movedEverything?: boolean; destinationChannelId?: string } = {}
  ): Promise<void> {
    try {
      const isMove =
        operationType === 'conversation_moved_source' ||
        operationType === 'conversation_moved_target';
      if (newParticipants.length === 0 && operationType !== 'conversation_moved_target') {
        return;
      }

      // Names are user-supplied, so everything interpolated into the markup is escaped.
      const esc = (value: string): string =>
        value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const channelPill = (id: string, label: string): string =>
        `<span data-channel-mention data-channel-id="${esc(id)}" data-channel-name="${esc(label)}" data-is-private="true">${esc(label)}</span>`;

      const names = newParticipants.map(p => esc(p.userName));
      let formattedUsers = '';
      if (names.length === 1) {
        formattedUsers = names[0];
      } else if (names.length > 1) {
        formattedUsers = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
      }
      const actor = esc(authData.name);

      const addedOrRemovedText = operationType === 'participants_added' ? 'added' : 'removed';
      let systemContent: string;
      if (operationType === 'conversation_moved_source') {
        const howMany = options.movedEverything ? 'all' : 'some of';
        const destination = options.destinationChannelId
          ? channelPill(
              options.destinationChannelId,
              newParticipants.map(p => p.userName).join(', ')
            )
          : formattedUsers;
        systemContent = `${actor} moved ${howMany} the messages from this conversation to ${destination}`;
      } else if (operationType === 'conversation_moved_target') {
        systemContent = `${actor} moved messages from a previous conversation into this one`;
      } else {
        systemContent = `${formattedUsers} ${names.length === 1 ? 'was' : 'were'} ${addedOrRemovedText} by ${actor}`;
      }

      // Create metadata
      const messageMetadata = {
        operationType,
        participants: newParticipants,
        adminUserId: authData.id,
        adminUserName: authData.name,
      };

      // Create conversation for system message
      const conversationData: CreateConversationInput = {
        channelId,
        createdBy: 'system',
        initialMessageId: 'temp', // Will be updated after message creation
      };

      const conversation = await this.conversationRepository.create(conversationData);

      // Create system message
      const messageData: CreateMessageInput = {
        conversationId: conversation.conversationId,
        senderId: isMove ? authData.id : newParticipants[0].userId,
        content: systemContent,
        msgType: MessageType.SYSTEM,
        hasAttachment: false,
        metadata: messageMetadata,
      };

      const createdMessage = await this.messageRepository.create(messageData);

      // Update conversation with real initial message ID
      await this.conversationRepository.update(conversation.conversationId, {
        initialMessageId: createdMessage.messageId,
      });
      await messageMetadataService.syncInitialMessageMd(conversation.conversationId);

      // Reopen DM for all participants so they can see the system message
      await this.channelUserStatusRepository.reopenForAllParticipants(channelId);

      // Get sender info
      const senderInfo = await this.getUserInfo(createdMessage.senderId);

      // Broadcast new conversation via WebSocket
      const conversationMessage = {
        conversationId: conversation.conversationId,
        channelId,
        messageId: createdMessage.messageId,
        senderId: createdMessage.senderId,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: openForSocket(createdMessage.content),
        msgType: createdMessage.msgType,
        hasAttachment: createdMessage.hasAttachment,
        attachments: [],
        createdAt: createdMessage.createdAt,
      };

      await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);
      await redisService.broadcastMessageToSession(channelId, conversationMessage);
    } catch (error) {
      logger.error('Error sending add/remove participants system message:', error);
      logger.error('Channel ID:', channelId);
      logger.error('Operation type:', operationType);
      logger.error('Participants:', newParticipants);
      // Rethrow the error so the caller can handle it appropriately
      throw error;
    }
  }

  // One system message for a batch of role changes, so a big batch is one message, one reopen and one broadcast.
  // A single change reads and carries metadata like the in-app updateParticipantRole mutator's message.
  async sendRoleUpdatedSystemMessage(
    channelId: string,
    actor: { id: string; name: string },
    changes: Array<{ userId: string; userName: string; oldRole: string; newRole: string }>
  ): Promise<void> {
    if (changes.length === 0) return;
    try {
      // Names are user-supplied and the content is rendered as markup, so escape them.
      const esc = (value: string): string =>
        value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const MAX_NAMES = 10;
      const list = (names: string[]): string => {
        const shown = names.slice(0, MAX_NAMES).map(esc);
        if (names.length > MAX_NAMES) shown.push(`${names.length - MAX_NAMES} others`);
        return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
      };

      let content: string;
      if (changes.length === 1) {
        content = `changed ${esc(changes[0].userName)}'s role to ${changes[0].newRole}`;
      } else {
        const byRole = new Map<string, string[]>();
        for (const change of changes) {
          byRole.set(change.newRole, [...(byRole.get(change.newRole) ?? []), change.userName]);
        }
        const parts = [...byRole].map(([role, names]) => `${list(names)} to ${role}`);
        content = `changed the roles of ${
          parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
        }`;
      }

      const conversation = await this.conversationRepository.create({
        channelId,
        createdBy: actor.id,
        initialMessageId: 'temp', // Will be updated after message creation
      });
      const createdMessage = await this.messageRepository.create({
        conversationId: conversation.conversationId,
        senderId: actor.id,
        content,
        msgType: MessageType.SYSTEM,
        hasAttachment: false,
        metadata: {
          operationType: 'role_updated',
          ...(changes.length === 1 && {
            targetUserId: changes[0].userId,
            targetUserName: changes[0].userName,
            oldRole: changes[0].oldRole,
            newRole: changes[0].newRole,
          }),
          changes,
          updatedBy: actor.id,
          updatedByName: actor.name,
        },
      });
      await this.conversationRepository.update(conversation.conversationId, {
        initialMessageId: createdMessage.messageId });
      await messageMetadataService.syncInitialMessageMd(conversation.conversationId);
      await this.channelUserStatusRepository.reopenForAllParticipants(channelId);

      const senderInfo = await this.getUserInfo(actor.id);
      const conversationMessage = {
        conversationId: conversation.conversationId,
        channelId,
        messageId: createdMessage.messageId,
        senderId: createdMessage.senderId,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: openForSocket(createdMessage.content),
        msgType: createdMessage.msgType,
        hasAttachment: createdMessage.hasAttachment,
        attachments: [],
        createdAt: createdMessage.createdAt };
      await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);
      await redisService.broadcastMessageToSession(channelId, conversationMessage);
    } catch (error) {
      logger.error('Error sending role-updated system message:', error);
      throw error;
    }
  }

  // Helper method to send initial message to a channel
  private async sendInitialMessage(
    channelId: string,
    senderId: string,
    messageContent: string
  ): Promise<{
    conversationId: string;
    initialMessage: {
      messageId: string;
      content: UnreadableString;
      msgType: MessageType;
      hasAttachment: boolean;
      attachments: any[];
      createdAt: Date;
      sender: any;
    };
  } | null> {
    try {
      // Create conversation
      const conversationData: CreateConversationInput = {
        channelId: channelId,
        createdBy: senderId,
        initialMessageId: 'temp', // Will be updated after message creation
      };

      const conversation = await this.conversationRepository.create(conversationData);

      // Create initial message
      const messageData: CreateMessageInput = {
        conversationId: conversation.conversationId,
        senderId: senderId,
        content: messageContent.trim(),
        msgType: MessageType.USER,
        hasAttachment: false
      };

      const createdMessage = await this.messageRepository.create(messageData);

      // Update conversation with real initial message ID
      await this.conversationRepository.update(conversation.conversationId, {
        initialMessageId: createdMessage.messageId });
      const targetChannel = await this.channelRepository.findById(channelId);
      if (targetChannel) {
        await ensureDmConversationAuthorParticipant({
          channelId,
          conversationId: conversation.conversationId,
          senderId,
          scopeType: targetChannel.scopeType as ChannelScopeType,
        });
      }
      await messageMetadataService.syncInitialMessageMd(conversation.conversationId);

      // Update channel last activity
      await this.channelRepository.updateLastActivity(channelId);

      // Reopen DM for all participants so they can see the message
      await this.channelUserStatusRepository.reopenForAllParticipants(channelId);

      // Get sender info
      const senderInfo = await this.getUserInfo(senderId);

      // Get channel participants for notifications and unread count
      const channelParticipants =
        await this.channelParticipantRepository.getChannelParticipants(channelId);

      // Get recipient IDs (all participants except sender)
      const recipientIds = channelParticipants
        .map(p => p.userId)
        .filter(userId => userId !== senderId);

      // Extract clean content for notification
      const cleanContent =
        messageContent.replace(/<[^>]*>/g, '').trim() || 'Sent a message';

      // Fetch workspaceId for notification URL
      const workspaceId = await this.channelRepository.getWorkspaceId(channelId);

      // Send notifications to recipients (skip for self-DMs)
      if (recipientIds.length > 0) {
        const isGroupDm = channelParticipants.length > 2;

        // @channel / @here in a group DM's first message must fire the explicit
        // channel-wide mention notification. This REST path bypasses the Zero
        // mutator pipeline, so the MessagesSideEffectHandler (which normally
        // handles special mentions) never runs — replicate its GROUP_DM branch here.
        const { hasChannel, hasHere } = extractSpecialMentions(messageContent);
        const mentionType = hasChannel ? '@channel' : hasHere ? '@here' : undefined;

        if (isGroupDm && mentionType) {
          const channel = await this.channelRepository.findById(channelId);
          // Personally mentioned members are sent without mentionType so the
          // @channel/@here toggle can't suppress their mention.
          const personalIds = mentionRecipients(
            await extractAllUsersForNotification(messageContent, workspaceId),
            { participantIds: new Set(recipientIds), senderId },
          ).map(u => u.userId);
          const personalSet = new Set(personalIds);
          const sendMentions = (userIds: string[], groupMentionType: '@channel' | '@here' | undefined) =>
            userIds.length === 0
              ? Promise.resolve()
              : notificationService.createMentionNotifications(
                  userIds,
                  createdMessage.messageId,
                  conversation.conversationId,
                  channelId,
                  channel?.name ?? channelId,
                  senderId,
                  senderInfo.name,
                  cleanContent,
                  workspaceId,
                  groupMentionType,
                  false, // isDMChannel
                  false, // isThreadMessage
                  senderInfo.picture ?? '',
                  undefined, // prefetchedData
                  true, // isGroupDM
                );
          await Promise.all([
            sendMentions(personalIds, undefined),
            sendMentions(recipientIds.filter(id => !personalSet.has(id)), mentionType),
          ]);

          // Mirror MessagesSideEffectHandler.handleSpecialMentionActivities: create
          // the activity-feed records for the @channel/@here audience so the mention
          // shows up in recipients' Activity, not just as a push notification.
          const audience =
            mentionType === '@channel'
              ? await getChannelParticipantsForMention(channelId)
              : await getOnlineChannelParticipants(channelId);
          const audienceUserIds = [
            ...new Set(audience.map(u => u.userId).filter(id => id && id !== senderId)),
          ];
          if (audienceUserIds.length > 0) {
            await activityService.createActivities(
              audienceUserIds.map(userId => ({
                id: uuidv4(),
                userId,
                actorId: senderId,
                actorAction: 'group_mention' as const,
                actionSource: 'message' as const,
                actionSourceId: createdMessage.messageId,
                messageId: createdMessage.messageId,
                channelId,
                isThreadActivity: false,
                classification: ActivityClassification.PENDING,
                classificationJobType: ActivityClassificationJobType.SPECIAL_MENTION_AUDIENCE,
              })),
            );
          }
        } else {
          await notificationService.createDirectMessageNotifications(
            recipientIds,
            createdMessage.messageId,
            conversation.conversationId,
            channelId,
            senderId,
            senderInfo.name,
            cleanContent,
            workspaceId,
            channelParticipants.length === 2 ? ChannelScopeType.DM : ChannelScopeType.GROUP_DM
          );
        }

        // Update unread counts for recipients (skip for self-DMs)
        await handleUnreadCount(
          channelId,
          true, // isDMChannel
          channelParticipants.map(p => ({ userId: p.userId })),
          senderId
        );
      }

      // Broadcast new conversation via WebSocket
      const conversationMessage = {
        conversationId: conversation.conversationId,
        channelId: channelId,
        messageId: createdMessage.messageId,
        senderId: createdMessage.senderId,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: openForSocket(createdMessage.content),
        msgType: createdMessage.msgType,
        hasAttachment: createdMessage.hasAttachment,
        attachments: [],
        createdAt: createdMessage.createdAt };

      await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);
      await redisService.broadcastMessageToSession(channelId, conversationMessage);

      return {
        conversationId: conversation.conversationId,
        initialMessage: {
          messageId: createdMessage.messageId,
          content: createdMessage.content,
          msgType: createdMessage.msgType as MessageType,
          hasAttachment: createdMessage.hasAttachment,
          attachments: [],
          createdAt: createdMessage.createdAt,
          sender: senderInfo,
        }
      };
    } catch (error) {
      logger.error('Error sending initial message:', error);
      // Don't fail the entire operation if message creation fails
      return null;
    }
  }

  // Helper method to send a forwarded message to a channel
  private async sendForwardedMessage(
    channelId: string,
    senderId: string,
    forwardedMessage: { originalMessageId: string; optionalMessage?: string }
  ): Promise<{
    conversationId: string;
    forwardedMessage: {
      messageId: string;
      content: UnreadableString;
      msgType: MessageType;
      hasAttachment: boolean;
      attachments: any[];
      createdAt: Date;
      sender: any;
      metadata: any;
    };
  } | null> {
    try {
      // Get the original message
      const originalMessage = await this.messageRepository.findById(
        forwardedMessage.originalMessageId
      );
      if (!originalMessage) {
        logger.error('Original message not found:', forwardedMessage.originalMessageId);
        return null;
      }

      const originalConversation = await this.conversationRepository.findById(
        originalMessage.conversationId
      );
      if (!originalConversation) {
        logger.error('Original conversation not found');
        return null;
      }

      // Check if user has access to original channel
      const hasAccess = await this.channelParticipantRepository.isParticipant(
        originalConversation.channelId,
        senderId
      );
      if (!hasAccess) {
        logger.error("User doesn't have access to original message channel");
        return null;
      }

      // Handle re-forwarding: if the original message is already forwarded, its optionalText (if
      // any) is what gets forwarded (forwardedMessageTemplate does that), and then no attachments
      // go along (it's either optionalText OR message content with attachments). The content is
      // sealed, so whether it has one comes as a fact.
      const isReForwarding = originalMessage.msgType === MessageType.FORWARDED;
      const originalFacts = isReForwarding
        ? await readRowFacts('Message', originalMessage, { content: { forwardedHasOptionalText: derive.forwardedHasOptionalText } }, originalMessage.workspaceId)
        : {};
      const useOptionalText = originalFacts.content?.forwardedHasOptionalText === true;

      // Get attachments from the original message (only if not using optionalText)
      const originalAttachments = useOptionalText
        ? []
        : await this.messageAttachmentRepository.findByMessageId(
            forwardedMessage.originalMessageId
          );

      // Get original sender info with fallback
      let originalSenderInfo;
      try {
        originalSenderInfo = await this.getUserInfo(originalMessage.senderId);
      } catch (error) {
        logger.warn('Original sender not found, using fallback:', originalMessage.senderId);
        originalSenderInfo = { name: 'Deleted User', picture: null };
      }

      let effectiveSenderName = originalSenderInfo.name || 'Unknown User';

      const meta = originalMessage.metadata as any;
      // The content is sealed, so a call message is known by its metadata only (the old text
      // match on "started a call" / "Call ended" / "joined the call" has no fact).
      const isCall =
        (originalMessage.msgType === MessageType.SYSTEM && meta?.isCallMessage === true) ||
        meta?.callId !== undefined;

      if (isCall) {
        effectiveSenderName = 'Xyne Call';
      }

      // Get sender info (read operation, can be outside transaction)
      const senderInfo = await this.getUserInfo(senderId);

      // The forward's XML, built by compose: the original's content is sealed.
      const forward = await composeSafe(
        {
          template: forwardedMessageTemplate,
          inputs: {
            originalMessageId: forwardedMessage.originalMessageId,
            originalSenderId: originalMessage.senderId,
            originalSenderName: effectiveSenderName,
            originalCreatedAt: originalMessage.createdAt.getTime(),
            originalConversationId: originalMessage.conversationId,
            originalChannelId: originalConversation?.channelId || null,
            originalMsgType: originalMessage.msgType ?? null,
            originalContent: originalMessage.content,
            // This untyped route receives the optional text as plain text; it is boxed as the
            // template's input (until the route moves to a contract that hands it over sealed).
            optionalText: forwardedMessage.optionalMessage ? UnreadableString.make(forwardedMessage.optionalMessage) : null,
          },
        },
        { workspaceId: originalMessage.workspaceId },
      );
      if (forward.unchanged) throw new Error('forward: a new message cannot be unchanged');
      const xmlContent = forward.value;

      // Use transaction for all write operations to maintain atomicity
      const channelWorkspaceId = await this.channelRepository.getWorkspaceId(channelId);
      const targetChannel = await this.channelRepository.findById(channelId);
      const result = await db.$transaction(async (tx) => {
        // Create conversation
      const conversation = await tx.conversation.create({
        data: {
          channelId: channelId,
          createdBy: senderId,
          initialMessageId: 'temp',
          workspaceId: channelWorkspaceId,
          lastActivityAt: new Date(),
          replyCount: 0,
          pinned: false,
        },
      });

        const forwardedMessageMetadata = {} as Record<string, unknown>;
        if (isCall) {
          forwardedMessageMetadata['isCallMessage'] = true;
          if (meta?.callId) {
            forwardedMessageMetadata['callId'] = meta.callId;
          }
        }

        // Create the forwarded message with XML content
        const createdMessage = await tx.message.create({
          data: {
            conversationId: conversation.conversationId,
            senderId: senderId,
            workspaceId: channelWorkspaceId,
            content: xmlContent,
            msgType: MessageType.FORWARDED,
            hasAttachment: originalAttachments.length > 0,
            metadata: forwardedMessageMetadata as Prisma.InputJsonValue,
          },
        });
        if (targetChannel) {
          await ensureDmConversationAuthorParticipant({
            channelId,
            conversationId: conversation.conversationId,
            senderId,
            scopeType: targetChannel.scopeType as ChannelScopeType,
            tx,
          });
        }

         // Copy attachments to the new message
         const copiedAttachments: any[] = [];
        if (originalAttachments.length > 0) {
           // Preserve the sender's display order: sort by explicit position
           // (falling back to createdAt/id for legacy rows), then stamp a fresh
           // strictly-increasing position + createdAt on each copy so the
           // forwarded message renders in the same order as the source.
           const orderedOriginalAttachments = [...originalAttachments].sort(
             (a, b) =>
               (a.position ?? Number.MAX_SAFE_INTEGER) -
                 (b.position ?? Number.MAX_SAFE_INTEGER) ||
               a.createdAt.getTime() - b.createdAt.getTime() ||
               a.id.localeCompare(b.id)
           );
           const forwardCloneBaseTs = Date.now();
           for (const [attIndex, attachment] of orderedOriginalAttachments.entries()) {
             const copiedAttachment = await tx.messageAttachment.create({
               data: {
                 entityId: createdMessage.messageId,
                 entityType: AttachmentEntityType.CHAT,
                 originalFilename: attachment.originalFilename,
                 size: attachment.size,
                 mimetype: attachment.mimetype,
                 url: attachment.url,
                 thumbnailUrl: attachment.thumbnailUrl || undefined,
                 uploadedByUserId: senderId,
                 createdBy: senderId,
                 storageProvider: attachment.storageProvider,
                 conversationId: conversation.conversationId,
                 workspaceId: channelWorkspaceId,
                metadata: (attachment.metadata as Record<string, any>) || {},
                 width: attachment.width ?? undefined,
                 height: attachment.height ?? undefined,
                 createdAt: new Date(forwardCloneBaseTs + attIndex),
                 position: attIndex,
               },
             });
             copiedAttachments.push(copiedAttachment);
           }
         }

        let totalReplyCount = 0;

        // If it is a call message, we want to clone all non-user bot messages (like transcipts/summaries)
        if (isCall) {
          // Get all bot thread messages from the original conversation
          const botMessages = await tx.message.findMany({
            where: {
              conversationId: originalMessage.conversationId,
              msgType: MessageType.BOT
            }
          });

          totalReplyCount = botMessages.length;

          // Insert the cloned bot messages into the new conversation
          for (let i = 0; i < botMessages.length; i++) {
            const botMsg = botMessages[i]!;
            const clonedMessage = await tx.message.create({
              data: {
                conversationId: conversation.conversationId,
                senderId: botMsg.senderId,
                workspaceId: channelWorkspaceId,
                content: botMsg.content,
                msgType: botMsg.msgType,
                hasAttachment: botMsg.hasAttachment,
                edited: botMsg.edited,
                isDeleted: botMsg.isDeleted,
                isSent: botMsg.isSent,
                showInChannel: botMsg.showInChannel,
                childConversationId: botMsg.childConversationId,
                metadata: (botMsg.metadata as Prisma.InputJsonValue) || {},
                visibleTo: botMsg.visibleTo,
              }
            });

            // If the bot message had attachments, clone them too
            if (botMsg.hasAttachment) {
              const botOriginalAttachments = await tx.messageAttachment.findMany({
                where: {
                  entityId: botMsg.messageId,
                  entityType: AttachmentEntityType.CHAT
                }
              });

              const botChannelWorkspaceId = await this.channelRepository.getWorkspaceId(conversation.channelId);
              const orderedBotAttachments = [...botOriginalAttachments].sort(
                (a, b) =>
                  (a.position ?? Number.MAX_SAFE_INTEGER) -
                    (b.position ?? Number.MAX_SAFE_INTEGER) ||
                  a.createdAt.getTime() - b.createdAt.getTime() ||
                  a.id.localeCompare(b.id)
              );
              const botCloneBaseTs = Date.now();
              for (const [botAttIndex, originalAtt] of orderedBotAttachments.entries()) {
                await tx.messageAttachment.create({
                  data: {
                    entityId: clonedMessage.messageId,
                    entityType: AttachmentEntityType.CHAT,
                    originalFilename: originalAtt.originalFilename,
                    size: originalAtt.size,
                    mimetype: originalAtt.mimetype,
                    url: originalAtt.url,
                    thumbnailUrl: originalAtt.thumbnailUrl || undefined,
                    uploadedByUserId: senderId,
                    createdBy: senderId,
                    storageProvider: originalAtt.storageProvider,
                    conversationId: conversation.conversationId,
                    workspaceId: botChannelWorkspaceId,
                    metadata: (originalAtt.metadata as Prisma.InputJsonValue) || {},
                    width: originalAtt.width ?? undefined,
                    height: originalAtt.height ?? undefined,
                    createdAt: new Date(botCloneBaseTs + botAttIndex),
                    position: botAttIndex,
                  }
                });
              }
            }
          }
        }

        // Update conversation with real initial message ID and replyCount
        await tx.conversation.update({
          where: { conversationId: conversation.conversationId },
          data: { 
            initialMessageId: createdMessage.messageId,
            replyCount: totalReplyCount,
          },
        });

        // Update channel last activity in channel_stats
        await tx.channelStats.upsert({
          where: { channelId },
          update: { lastActivityAt: new Date() },
          create: { channelId, lastActivityAt: new Date(), workspaceId: channelWorkspaceId },
        });

        // Reopen DM for all participants so they can see the message
        await tx.channelUserStatus.updateMany({
          where: { channelId: channelId, isClosed: true },
          data: { isClosed: false, updatedAt: new Date() },
        });

        return {
          conversation,
          createdMessage,
          copiedAttachments,
        };
      });
      await messageMetadataService.syncInitialMessageMd(result.conversation.conversationId);

      // Get channel participants for notifications and unread count
      const channelParticipants = await this.channelParticipantRepository.getChannelParticipants(channelId);

      // Notification text: the forwarded content is sealed, so it says what happened, not what.
      const cleanContent = result.createdMessage.hasAttachment ? 'Forwarded an attachment' : 'Forwarded a message';

      // Get recipient IDs (all participants except sender)
      const recipientIds = channelParticipants
        .map(p => p.userId)
        .filter(userId => userId !== senderId);

      // Fetch workspaceId for notification URL
      const workspaceId = await this.channelRepository.getWorkspaceId(channelId);

      // Send notifications to recipients (skip for self-DMs)
      if (recipientIds.length > 0) {
        const mentionedIds = new Set<string>();
        if (channelParticipants.length > 2 && forwardedMessage.optionalMessage) {
          try {
            const mentioned = mentionRecipients(
              await extractAllUsersForNotification(forwardedMessage.optionalMessage, workspaceId),
              { participantIds: new Set(recipientIds), senderId },
            );
            if (mentioned.length > 0) {
              const members = await db.user.findMany({
                where: { id: { in: channelParticipants.map(p => p.userId) } },
                select: { id: true, name: true, displayName: true },
              });
              const nameById = new Map(members.map(u => [u.id, u.displayName || u.name]));
              mentioned.forEach(u => mentionedIds.add(u.userId));
              await notifyMentioned([...mentionedIds], {
                workspaceId,
                messageId: result.createdMessage.messageId,
                conversationId: result.conversation.conversationId,
                channelId,
                channelName: formatDmChannelName(channelParticipants.map(p => nameById.get(p.userId) || 'Unknown')),
                senderId,
                senderName: senderInfo.name,
                senderPicture: senderInfo.picture ?? '',
                cleanContent,
                isReply: false,
                isGroupDM: true,
              });
              await activityService.createActivities(
                mentionActivities(mentioned, {
                  messageId: result.createdMessage.messageId,
                  channelId,
                  senderId,
                  isThreadActivity: false,
                }),
              );
            }
          } catch (error) {
            logger.error('Error delivering mentions for forwarded message:', error);
          }
        }
        await notificationService.createDirectMessageNotifications(
          recipientIds.filter(id => !mentionedIds.has(id)),
          result.createdMessage.messageId,
          result.conversation.conversationId,
          channelId,
          senderId,
          senderInfo.name,
          cleanContent,
          workspaceId,
          channelParticipants.length === 2 ? ChannelScopeType.DM : ChannelScopeType.GROUP_DM
        );

        // Update unread counts for recipients (skip for self-DMs)
        await handleUnreadCount(
          channelId,
          true, // isDMChannel
          channelParticipants.map(p => ({ userId: p.userId })),
          senderId
        );
      }

      // Broadcast new conversation via WebSocket
      const conversationMessage = {
        conversationId: result.conversation.conversationId,
        channelId: channelId,
        messageId: result.createdMessage.messageId,
        senderId: result.createdMessage.senderId,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: openForSocket(result.createdMessage.content),
        msgType: result.createdMessage.msgType,
        hasAttachment: result.createdMessage.hasAttachment,
        attachments: result.copiedAttachments,
        createdAt: result.createdMessage.createdAt,
      };

      await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);
      await redisService.broadcastMessageToSession(channelId, conversationMessage);

      return {
        conversationId: result.conversation.conversationId,
        forwardedMessage: {
          messageId: result.createdMessage.messageId,
          content: result.createdMessage.content,
          msgType: result.createdMessage.msgType as MessageType,
          hasAttachment: result.createdMessage.hasAttachment,
          attachments: result.copiedAttachments,
          createdAt: result.createdMessage.createdAt,
          sender: senderInfo,
          metadata: {},
        } };
    } catch (error) {
      logger.error('Error sending forwarded message:', error);
      // Don't fail the entire operation if message creation fails
      return null;
    }
  }

  // POST /api/channels - Create new channel
  // A body that is not an object has no fields: the answer the field checks below give then.
  create = controller(api.channels.create, { invalidRequest: () => new ContractError(400, {
    error: 'ScopeType and projectId are required',
    details: { scopeType: 'ScopeType is required', projectId: 'ProjectId is required' } }) }, async (input, reply) => {
    try {
      const {
        scopeType,
        scopeId, // For DM channels - other user ID (not stored in DB)
        name,
        description,
        visibility,
        projectId,
        participants,
        type: channelType,
        assigneeUserGroupId,
        deskType,
        dlEmail,
        slackChannelId,
        installedAppId,
        boardId,
        callConnectionId,
        callRoutingKeys,
        callIsDefault,
      }: {
        scopeType: ChannelScopeType;
        scopeId?: string;
        name?: string;
        description?: string;
        visibility?: ChannelVisibility;
        projectId?: string;
        participants?: string[];
        type?: 'DEFAULT' | 'EMAIL' | 'SUPPORT' | 'SLACK' | 'APP' | 'CALL' | 'CHANNELS';
        assigneeUserGroupId?: string;
        deskType?: DeskType;
        dlEmail?: string;
        slackChannelId?: string;
        installedAppId?: string;
        boardId?: string;
        callConnectionId?: string;
        callRoutingKeys?: string[];
        callIsDefault?: boolean;
      } = input.body as never;

      const userId = input.user!.id;

      // Validate required fields. projectId is OPTIONAL only for a NATIVE channel
      // (scopeType DEFAULT + type DEFAULT/unset). Everything else still requires a
      // project: every desk type (EMAIL/SLACK/APP/CALL/SUPPORT/SOCIAL_MEDIA/SDLC — and
      // any future type), plus DM/GROUP_DM/TICKET/DOCUMENT. Inverted on purpose so a
      // new desk type is projectId-required by default without editing this check.
      const isNativeChannel =
        scopeType === ChannelScopeType.DEFAULT &&
        (channelType === undefined || channelType === 'DEFAULT');
      const projectIdRequired = !isNativeChannel;
      if (!scopeType || (projectIdRequired && !projectId)) {
        throw new ContractError(400, {
          error: projectIdRequired ? 'ScopeType and projectId are required' : 'ScopeType is required',
          details: {
            scopeType: !scopeType ? 'ScopeType is required' : undefined,
            projectId: projectIdRequired && !projectId ? 'ProjectId is required' : undefined,
          }
        });
      }

      // For non-DM channels, name is required
      if (scopeType !== 'DM' && !name) {
        throw new ContractError(400, {
          error: 'Name is required for non-DM channels'
        });
      }

      // Validate scopeType using Prisma enum
      const validScopeTypes = Object.values(ChannelScopeType);
      if (!validScopeTypes.includes(scopeType)) {
        throw new ContractError(400, {
          error: 'Invalid scopeType',
          validValues: validScopeTypes
        });
      }

      // Validate visibility if provided using Prisma enum
      if (visibility) {
        const validVisibilities = Object.values(ChannelVisibility);
        if (!validVisibilities.includes(visibility)) {
          throw new ContractError(400, {
            error: 'Invalid visibility',
            validValues: validVisibilities
          });
        }
      }

      // EMAIL channels — deskType is required, and DL desks need extra validation.
      if (channelType === 'EMAIL') {
        if (!deskType || (deskType !== DeskType.EMAIL && deskType !== DeskType.DL)) {
          throw new ContractError(400, { error: 'deskType (EMAIL or DL) is required for EMAIL channels' });
        }
        if (deskType === DeskType.DL) {
          if (!dlEmail) {
            throw new ContractError(400, { error: 'dlEmail is required when deskType is DL' });
          }
          const workspaceId = input.user!.workspaceId!;
          const sharedSource = await db.externalSource.findFirst({
            where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: { in: ['google', 'microsoft'] }, isActive: true },
            select: { displayName: true, isActive: true },
          });
          if (!sharedSource) {
            throw new ContractError(409, { error: 'Workspace has no shared desk email configured' });
          }
          if (!sharedSource.isActive) {
            throw new ContractError(409, { error: 'Shared mailbox is disconnected' });
          }
          const claimants = await db.emailChannelPreference.findMany({
            where: { workspaceId, OR: [{ dlEmail: { not: null } }, { NOT: { dlAliases: null } }] },
            select: { dlEmail: true, dlAliases: true },
          });
          const target = dlEmail.trim().toLowerCase();
          if (claimants.some(pref => dlAddressesFor(pref).includes(target))) {
            throw new ContractError(409, { error: 'A desk already exists for this DL' });
          }
        }
      }

      if (channelType === 'CALL') {
        if (!deskType || deskType !== DeskType.CALL) {
          throw new ContractError(400, { error: 'deskType CALL is required for CALL channels' });
        }
        // Optional: a call desk can also get its connection later in Desk Settings.
        if (callConnectionId !== undefined) {
          const validRoutingKeys =
            callRoutingKeys === undefined ||
            (Array.isArray(callRoutingKeys) && callRoutingKeys.every(key => typeof key === 'string'));
          if (
            typeof callConnectionId !== 'string' ||
            !validRoutingKeys ||
            (callIsDefault !== undefined && typeof callIsDefault !== 'boolean')
          ) {
            throw new ContractError(400, { error: 'Invalid call connection settings' });
          }
          const callConnection = await callConnectionService.get(input.user!.workspaceId!, callConnectionId);
          if (!callConnection) {
            throw new ContractError(400, { error: 'Call connection not found' });
          }
          // A taken campaign or default is rejected before the desk is created.
          try {
            await deskCallSettingsService.assertNewDeskRoutingFree(
              input.user!.workspaceId!,
              callConnection.id,
              { routingKeys: callRoutingKeys ?? [], isDefault: callIsDefault === true },
              callConnection.provider.routingKeyLabel,
            );
          } catch (error) {
            if (error instanceof CallConfigError) {
              throw new ContractError(error.statusCode, { error: error.message });
            }
            throw error;
          }
        }
      }

      // SLACK channels — slackChannelId is required, workspace must have Slack connected.
      if (channelType === 'SLACK') {
        if (!slackChannelId) {
          throw new ContractError(400, { error: 'slackChannelId is required for SLACK channels' });
        }
        const slackWorkspaceSource = await db.externalSource.findFirst({
          where: { workspaceId: input.user!.workspaceId!, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true } });
        if (!slackWorkspaceSource) {
          throw new ContractError(503, { error: 'Slack is not connected for this workspace. Please connect Slack first.' });
        }
        const sourceName = buildSlackDeskSourceName(slackChannelId);
        // Scoped to the caller's workspace: `sourceName` is derived from the
        // caller-supplied slackChannelId, so an unscoped lookup would let one
        // workspace find — and the reactivate path below repoint — another
        // workspace's desk source. A row owned elsewhere is simply not found, and
        // the create falls through to a truthful `name` unique violation.
        const existingSource = await db.externalSource.findFirst({
          where: { name: sourceName, workspaceId: input.user!.workspaceId! },
          select: { id: true, isActive: true } });
        if (existingSource?.isActive) {
          throw new ContractError(409, { error: 'A desk already exists for this Slack channel' });
        }
      }

      if (channelType === 'APP') {
        if (!installedAppId) {
          throw new ContractError(400, { error: 'installedAppId is required for APP channels' });
        }
        const installedApp = await db.installedApps.findUnique({
          where: { id: installedAppId },
          select: { id: true, userId: true, user: { select: { workspaceId: true } } } });
        if (!installedApp || installedApp.user.workspaceId !== input.user!.workspaceId!) {
          throw new ContractError(404, { error: 'App is not installed in this workspace' });
        }
        const hasDeskWrite = await db.installedAppPermission.findFirst({
          where: {
            installedAppId,
            status: { in: [AppPermissionStatus.APPROVED, AppPermissionStatus.PENDINGDELETE] },
            permission: { name: 'desk', type: AppPermissionType.WRITE },
          },
          select: { id: true },
        });
        if (!hasDeskWrite) {
          throw new ContractError(403, { error: 'App must have the desk:write permission to back a desk' });
        }
      }

      // Checked before the desk channel is created, so a refused link leaves nothing behind.
      let channelsDeskAppName = '';
      if (channelType === 'CHANNELS') {
        if (!installedAppId) {
          throw new ContractError(400, { error: 'installedAppId is required for Channels desks' });
        }
        const channelsDeskApp = await findInstalledApp(input.user!.workspaceId!, installedAppId);
        if (!channelsDeskApp) {
          throw new ContractError(404, { error: 'Installed app not found in this workspace.' });
        }
        // The app's channels feed the desk, so only its creator or an app admin may link it.
        if (channelsDeskApp.createdBy !== userId && !(await canManageApps(userId))) {
          throw new ContractError(403, { error: "Only the app's creator or an app admin can link it to a desk." });
        }
        // An archived desk still holds the app; unarchiving it is how the app gets its desk back.
        if (await channelsDeskOf(installedAppId, { evenIfArchived: true })) {
          throw new ContractError(409, { error: 'This app already has a desk. If it is archived, unarchive it.' });
        }
        channelsDeskAppName = channelsDeskApp.name;
      }

      // For DM channels, ensure scopeId is provided (other user's ID)
      if (scopeType === 'DM' && !scopeId) {
        throw new ContractError(400, {
          error: 'scopeId (other user ID) is required for DM channels'
        });
      }

      // For DM channels, validate that participants array is not provided
      // DM channels should only have 2 participants: creator and scopeId user
      if (scopeType === 'DM' && participants && participants.length > 0) {
        throw new ContractError(400, {
          error: 'A direct message can only be created with one other member. Do not provide participants array for DM channels.'
        });
      }

      // For DM channels, check if channel already exists
      if (scopeType === 'DM' && scopeId) {
        const existingDM = await this.channelRepository.getDMChannel(userId, scopeId);
        if (existingDM) {
          return {
            message: 'DM channel already exists',
            id: existingDM.id,
            name: existingDM.name,
            scopeType: existingDM.scopeType,
            createdAt: existingDM.createdAt };
        }
      }

      // The DM target is caller-supplied; scope it to the caller's workspace (from
      // the session, not the request) so a member cannot DM a user in another
      // workspace by id substitution. Rejected before the channel is created.
      if (scopeType === 'DM' && scopeId) {
        const dmTarget = await this.userRepository.findByIdInWorkspace(scopeId, input.user!.workspaceId!);
        if (!dmTarget || dmTarget.status !== 'ACTIVE') {
          throw new ContractError(404, { error: 'Participant not found or inactive' });
        }
      }

      // For DM channels, auto-generate name from user IDs
      let channelName: string;
      if (scopeType === 'DM' && scopeId) {
        channelName = [userId, scopeId].sort().join(",");
      } else {
        channelName = name!; // Already validated above
      }

      // Create channel
      const isDmScope = scopeType === ChannelScopeType.DM || scopeType === ChannelScopeType.GROUP_DM;
      const channelData: CreateChannelInput = {
        scopeType,
        name: channelName,
        description,
        visibility: (isDmScope ? 'PRIVATE' : (visibility || 'PUBLIC')) as ChannelVisibility,
        createdBy: userId,
        projectId,
        workspaceId: input.user!.workspaceId!,
        type: (channelType || 'DEFAULT') as ChannelType,
        // Desk channels: honour the requested board as the default mapping (else oldest).
        ...(boardId && { defaultBoardId: boardId }),
      };

      const channel = await this.channelRepository.create(channelData);

      // Add creator as channel participant with admin role
      await this.channelParticipantRepository.addParticipant(
        channel.id,
        userId,
        ChannelRole.ADMIN
      );

      // For DM channels, add the other user as participant
      if (scopeType === 'DM' && scopeId) {
        await this.channelParticipantRepository.addParticipant(
          channel.id,
          scopeId,
          ChannelRole.MEMBER
        );
      }

      // Add additional participants if provided
      const participantAddResults: Array<{ userId: string; success: boolean; error?: string }> = [];

      if (participants && participants.length > 0) {
        // Validate participants are valid user IDs
        const validParticipants = participants.filter(p =>
          typeof p === 'string' && p.trim().length > 0 && p !== userId
        );

        for (const participantId of validParticipants) {
          try {
            // Scope the caller-supplied id to the session workspace: a participant
            // in another workspace resolves to null and is refused, not added.
            const user = await this.userRepository.findByIdInWorkspace(participantId, input.user!.workspaceId!);
            if (user && user.status === 'ACTIVE') {
              await this.channelParticipantRepository.addParticipant(
                channel.id,
                participantId,
                ChannelRole.MEMBER
              );
              participantAddResults.push({ userId: participantId, success: true });
            } else {
              participantAddResults.push({
                userId: participantId,
                success: false,
                error: 'User not found or inactive'
              });
            }
          } catch (error) {
            logger.warn(`Failed to add participant ${participantId}:`, error);
            participantAddResults.push({
              userId: participantId,
              success: false,
              error: 'Failed to add participant'
            });
          }
        }
      }

      // Save EmailChannelPreference for EMAIL desks
      if (channelType === 'EMAIL') {
        const isDl = deskType === DeskType.DL;
        let resolvedBoardId: string | undefined = boardId;
        if (isDl && !resolvedBoardId) {
          const firstBoard = await db.board.findFirst({
            where: { projectId: projectId },
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          });
          resolvedBoardId = firstBoard?.id;
          if (!resolvedBoardId) {
            logger.error('Cannot create DL desk: project has no boards', { projectId: projectId });
            await db.channel.delete({ where: { id: channel.id } }).catch(() => {});
            throw new ContractError(409, { error: 'Project has no boards configured — cannot create DL desk' });
          }
        }
        try {
          await this.emailChannelPreferenceRepository.create({
            channelId: channel.id,
            ownerUserId: userId,
            ...(assigneeUserGroupId && { assigneeUserGroupId }),
            deskType: deskType!,
            ...(resolvedBoardId && { boardId: resolvedBoardId }),
            ...(isDl && {
              dlEmail: dlEmail!,
              workspaceId: input.user!.workspaceId!,
              sendAsEmail: dlEmail! }) });
        } catch (error) {
          if (isDl) {
            logger.error('Failed to create DL EmailChannelPreference, rolling back channel', error);
            await db.channel.delete({ where: { id: channel.id } }).catch(err => {
              logger.error(`Channel rollback failed for ${channel.id}`, err);
            });
            const code = (error as { code?: string })?.code;
            if (code === 'P2002') {
              throw new ContractError(409, { error: 'A desk already exists for this DL' });
            } else {
              throw new ContractError(500, { error: 'Failed to create DL desk' });
            }
          }
          logger.error('Failed to create EmailChannelPreference:', error);
          // Don't fail the entire channel creation if preference fails
        }
      }

      if (channelType === 'CALL') {
        try {
          let callBoardId = boardId;
          if (!callBoardId) {
            const firstBoard = await db.board.findFirst({
              where: { projectId: projectId },
              orderBy: { createdAt: 'asc' },
              select: { id: true },
            });
            if (!firstBoard) {
              await db.channel.delete({ where: { id: channel.id } }).catch(() => {});
              throw new ContractError(409, { error: 'Project has no boards configured — cannot create call desk' });
            }
            callBoardId = firstBoard.id;
          }

          await this.emailChannelPreferenceRepository.create({
            channelId: channel.id,
            ownerUserId: userId,
            deskType: DeskType.CALL,
            boardId: callBoardId,
            emailMergeMode: EmailMergeMode.DISABLED,
            ...(assigneeUserGroupId && { assigneeUserGroupId }) });

          if (callConnectionId) {
            await deskCallSettingsService.save(input.user!.workspaceId!, channel.id, {
              connectionId: callConnectionId,
              routingKeys: callRoutingKeys ?? [],
              isDefault: callIsDefault === true,
            });
          }
        } catch (error) {
          // A refusal from inside the block already rolled the channel back.
          if (error instanceof ContractError) throw error;
          logger.error('Failed to create call desk resources, rolling back channel', error);
          await db.emailChannelPreference.deleteMany({ where: { channelId: channel.id } }).catch(() => {});
          await db.channel.delete({ where: { id: channel.id } }).catch(err => {
            logger.error(`Channel rollback failed for ${channel.id}`, err);
          });
          // e.g. a campaign another desk already routes: tell the user why.
          if (error instanceof CallConfigError) {
            throw new ContractError(error.statusCode, { error: error.message });
          }
          throw new ContractError(500, { error: 'Failed to create call desk' });
        }
      }

      if (channelType === 'CHANNELS') {
        try {
          const channelsDeskBoardId =
            boardId ??
            (await db.board.findFirst({ where: { projectId }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id;
          if (!channelsDeskBoardId) {
            await db.channel.delete({ where: { id: channel.id } }).catch(() => {});
            throw new ContractError(409, { error: 'Project has no boards configured — cannot create channels desk' });
          }
          await this.emailChannelPreferenceRepository.create({
            channelId: channel.id,
            ownerUserId: userId,
            deskType: DeskType.CHANNELS,
            boardId: channelsDeskBoardId,
            emailMergeMode: EmailMergeMode.DISABLED,
            ...(assigneeUserGroupId && { assigneeUserGroupId }) });
          await linkChannelsDesk({
            workspaceId: input.user!.workspaceId!,
            installedAppId: installedAppId!,
            appName: channelsDeskAppName,
            deskChannelId: channel.id,
            linkedBy: userId,
          });
        } catch (error) {
          // A refusal from inside the block already rolled the channel back.
          if (error instanceof ContractError) throw error;
          logger.error('Failed to create channels desk, rolling back channel', error);
          await db.emailChannelPreference.deleteMany({ where: { channelId: channel.id } }).catch(() => {});
          await db.channel.delete({ where: { id: channel.id } }).catch(err => {
            logger.error(`Channel rollback failed for ${channel.id}`, err);
          });
          throw new ContractError(500, { error: 'Failed to create channels desk' });
        }
      }

      // Save EmailChannelPreference + ExternalSource for SLACK channels
      if (channelType === 'SLACK' && slackChannelId) {
        try {
          let slackBoardId = boardId;
          if (!slackBoardId) {
            const firstBoard = await db.board.findFirst({
              where: { projectId: projectId },
              orderBy: { createdAt: 'asc' },
              select: { id: true } });
            if (!firstBoard) {
              await db.channel.delete({ where: { id: channel.id } }).catch(() => {});
              throw new ContractError(409, { error: 'Project has no boards configured — cannot create Slack desk' });
            }
            slackBoardId = firstBoard.id;
          }

          await this.emailChannelPreferenceRepository.create({
            channelId: channel.id,
            ownerUserId: userId,
            deskType: DeskType.SLACK,
            boardId: slackBoardId,
            emailMergeMode: EmailMergeMode.DISABLED,
            ...(assigneeUserGroupId && { assigneeUserGroupId }) });

          const sourceName = buildSlackDeskSourceName(slackChannelId);
          // Read bot token from workspace-level Slack source
          const slackWorkspaceSource = await db.externalSource.findFirst({
            where: { workspaceId: input.user!.workspaceId!, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true } });
          if (!slackWorkspaceSource) {
            await db.channel.delete({ where: { id: channel.id } }).catch(() => {});
            throw new ContractError(503, { error: 'Slack is not connected for this workspace' });
          }
          const slackCreds = JSON.parse(decrypt(slackWorkspaceSource.credentials));
          const credentials = encrypt(JSON.stringify({
            signingSecret: slackCreds.signingSecret,
            botOauthToken: slackCreds.botOauthToken,
          }));

          // Reactivate existing or create new ExternalSource. Workspace-scoped for
          // the same reason as the pre-check above.
          const existingSource = await db.externalSource.findFirst({
            where: { name: sourceName, workspaceId: input.user!.workspaceId! },
            select: { id: true } });

          if (existingSource) {
            await db.externalSource.update({
              where: { id: existingSource.id },
              data: { isActive: true, credentials, channelId: channel.id, displayName: name! },
            });
          } else {
            await db.externalSource.create({
              data: {
                name: sourceName,
                sourceType: 'slack-desk',
                displayName: name!,
                channelId: channel.id,
                credentials,
                isActive: true,
                workspaceId: input.user!.workspaceId! } });
          }
        } catch (error) {
          // A refusal from inside the block already rolled the channel back.
          if (error instanceof ContractError) throw error;
          logger.error('Failed to create Slack desk resources, rolling back channel', error);
          await db.channel.delete({ where: { id: channel.id } }).catch(err => {
            logger.error(`Channel rollback failed for ${channel.id}`, err);
          });
          const code = (error as { code?: string })?.code;
          if (code === 'P2002') {
            throw new ContractError(409, { error: 'A desk with this Slack channel already exists' });
          } else {
            throw new ContractError(500, { error: 'Failed to create Slack desk' });
          }
        }
      }

      if (channelType === 'APP' && installedAppId) {
        try {
          let appBoardId = boardId;
          if (!appBoardId) {
            const firstBoard = await db.board.findFirst({
              where: { projectId: projectId },
              orderBy: { createdAt: 'asc' },
              select: { id: true } });
            if (!firstBoard) {
              await db.channel.delete({ where: { id: channel.id } }).catch(() => {});
              throw new ContractError(409, { error: 'Project has no boards configured — cannot create app desk' });
            }
            appBoardId = firstBoard.id;
          }

          const installedApp = await db.installedApps.findUnique({
            where: { id: installedAppId },
            select: { id: true, userId: true, user: { select: { workspaceId: true } } } });
          if (!installedApp || installedApp.user.workspaceId !== input.user!.workspaceId!) {
            await db.channel.delete({ where: { id: channel.id } }).catch(() => {});
            throw new ContractError(404, { error: 'App is not installed in this workspace' });
          }

          await this.emailChannelPreferenceRepository.create({
            channelId: channel.id,
            ownerUserId: userId,
            deskType: DeskType.APP,
            boardId: appBoardId,
            emailMergeMode: EmailMergeMode.DISABLED,
            ...(assigneeUserGroupId && { assigneeUserGroupId }) });

          await this.externalSourceRepository.connectAppToChannel({
            channelId: channel.id,
            installedAppId,
            workspaceId: input.user!.workspaceId!,
            displayName: name! });

          await this.channelParticipantRepository.addParticipant(
            channel.id,
            installedApp.userId,
            ChannelRole.MEMBER
          );
        } catch (error) {
          // A refusal from inside the block already rolled the channel back.
          if (error instanceof ContractError) throw error;
          logger.error('Failed to create app desk resources, rolling back channel', error);
          await db.channel.delete({ where: { id: channel.id } }).catch(err => {
            logger.error(`Channel rollback failed for ${channel.id}`, err);
          });
          const code = (error as { code?: string })?.code;
          if (code === 'P2002') {
            throw new ContractError(409, { error: 'A desk already exists for this channel' });
          } else {
            throw new ContractError(500, { error: 'Failed to create app desk' });
          }
        }
      }

      // ChannelBoardMapping is now populated by ChannelRepository.create itself
      // (dual-write for any channel creation path), so no manual createMany here.

      // Create activities for all channel members (excluding creator)
      await createChannelCreatedActivity(channel.id, userId);

      // Track channel creation activity
      void userActivityTrackingService.trackChannelCreated(userId, {
        channelId: channel.id,
        name: channel.name,
        scopeType: channel.scopeType,
      });

      // Queue channel for Vespa ingestion AFTER participants are added
      //await this.channelRepository.queueChannelForVespa(channel.id, 'feed');

      // Response includes participant addition results
      const response: CreateChannelResponse = {
        channelId: channel.id,
        id: channel.id,
        name: channel.name,
        scopeType: channel.scopeType as ChannelScopeType,
        description: channel.description,
        visibility: channel.visibility as ChannelVisibility,
        projectId: projectId ?? '',
        createdAt: channel.createdAt,
      };

      // Include participant results if any were processed
      if (participantAddResults.length > 0) {
        response.participantResults = {
          total: participantAddResults.length,
          successful: participantAddResults.filter(r => r.success).length,
          failed: participantAddResults.filter(r => !r.success).length,
          details: participantAddResults
        };
      }

      // Queue Vespa job in background
      const allParticipantIds = [userId]; // Creator
      if (scopeType === 'DM' && scopeId) {
        allParticipantIds.push(scopeId); // DM partner
      }
      participantAddResults.forEach(p => {
        if (p.success) {
          allParticipantIds.push(p.userId); // Additional participants
        }
      });

      // Queue Vespa job in background - worker will handle all processing
      vespaQueue.addJob({
        schema: channelSchema,
        jobType: "feed",
        docId: channel.id,
        userId: userId,
        workspaceId: input.user!.workspaceId! }).catch(async (error) => {
        logger.error('Error queuing Vespa job for channel:', error);
        // Log failed insertion to Postgres for later retry
        try {
          const vespaLogs = db.vespaInsertionLogs;
          if (vespaLogs) {
            await vespaLogs.create({
              data: {
                status: "FAILED",
                type: "INSERT",
                entityId: channel.id,
                entityType: channelSchema,
                namespace: NAMESPACE,
                errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
                errorDetails: JSON.stringify(error),
                userId: userId,
                createdAt: new Date(),
                workspaceId: input.user!.workspaceId! } });
          }
        } catch (dbError) {
          logger.error('Failed to log Vespa insertion error to database:', dbError);
        }
      });

      reply.status(201);
      return { ...response };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error creating channel:', error);

      // Handle specific duplicate channel error
      if (error instanceof Error && error.message.includes('already exists in organization')) {
        throw new ContractError(409, {
          error: 'DUPLICATE_CHANNEL_NAME',
          message: error.message
        });
      }

      // Handle database unique constraint violation (if migration is applied)
      if (error instanceof Error && error.message.includes('unique_channel_per_org_scope')) {
        throw new ContractError(409, {
          error: 'DUPLICATE_CHANNEL_NAME',
          message: 'A channel with this name already exists in this organization'
        });
      }

      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  /**
   * POST /api/channels as an Express handler, for the callers that run a product controller
   * (the Xyne Apps channel create): runs the typed route above and answers as it does.
   */
  createChannel = async (req: Request, res: Response): Promise<void> => {
    try {
      const answer = await callTyped(api.channels.create, req, { params: req.params, query: req.query, body: req.body });
      res.status(answer.status).json(answer.body);
    } catch (error) {
      if (error instanceof ContractError) {
        res.status(error.status).json(error.body);
        return;
      }
      logger.error('Error creating channel:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // GET /api/users/me/dms - The caller's DM and group DM channels
  getUserDMs = controller(api.users.dms, async (input) => {
    try {
      const userId = input.user!.id;

      // Get user's channel participations for DM channels only
      const userParticipations = await this.channelParticipantRepository.getUserChannels(userId);

      // Get all DM channels where user is a participant
      const dmChannelIds = userParticipations
        .map(p => p.id);

      if (dmChannelIds.length === 0) {
        return {
          channels: [],
          total: 0 };
      }

      const allDMChannels = await this.channelRepository.getChannelsByIds(dmChannelIds);

      // Filter to only include USER (1-on-1 DMs) and GROUP_DM scope types
      const dmChannels = allDMChannels.filter(channel =>
        channel.scopeType === ChannelScopeType.DM || channel.scopeType === ChannelScopeType.GROUP_DM
      );

      if (dmChannels.length === 0) {
        return {
          channels: [],
          total: 0 };
      }

      const channelIds = dmChannels.map(c => c.id);

      // Batch fetch all related data to avoid N+1 queries
      const [allConversations, allParticipants, allUnreadCounts, allChannelStats] = await Promise.all([
        // Fetch all conversations for all channels in one query
        this.conversationRepository.findMany({
          where: { channelId: { in: channelIds } }
        }),
        // Fetch all participants for all channels in one query
        this.channelParticipantRepository.findMany({
          where: { channelId: { in: channelIds } }
        }),
        // Fetch all unread counts for all channels
        Promise.all(channelIds.map(channelId =>
          unreadService.getUnreadCountForChannel(channelId, userId)
        )),
        // Fetch all channel stats for lastActivityAt
        db.channelStats.findMany({
          where: { channelId: { in: channelIds } }
        }),
      ]);

      // Create maps for efficient lookup
      const conversationsByChannel = new Map<string, any[]>();
      allConversations.forEach(conv => {
        if (!conversationsByChannel.has(conv.channelId)) {
          conversationsByChannel.set(conv.channelId, []);
        }
        conversationsByChannel.get(conv.channelId)!.push(conv);
      });

      const participantsByChannel = new Map<string, any[]>();
      allParticipants.forEach(participant => {
        if (!participantsByChannel.has(participant.channelId)) {
          participantsByChannel.set(participant.channelId, []);
        }
        participantsByChannel.get(participant.channelId)!.push(participant);
      });

      const unreadCountMap = new Map(channelIds.map((id, index) => [id, allUnreadCounts[index]]));
      const channelStatsMap = new Map(allChannelStats.map(s => [s.channelId, s]));

      // Collect all unique user IDs for batch user fetch
      const userIds = new Set<string>();
      allParticipants.forEach(p => {
        if (p.userId && p.userId !== userId) {
          userIds.add(p.userId);
        }
      });

      // Batch fetch all user info
      const users = await this.userRepository.findMany({
        where: { id: { in: Array.from(userIds) } }
      });
      const userMap = new Map(users.map(u => ({ id: u.id, name: u.displayName || u.name, email: u.email, picture: u.picture })).map(u => [u.id, u]));

      // Assemble the response data
      const dmChannelsWithCounts = dmChannels.map(channel => {
        const conversations = conversationsByChannel.get(channel.id) || [];
        const participants = participantsByChannel.get(channel.id) || [];
        const participation = userParticipations.find(p => p.id === channel.id);
        const unreadCount = unreadCountMap.get(channel.id) || 0;

        // Get DM partner info - determine who the partner is relative to current user
        let partnerInfo = null;
        if (channel.scopeType === ChannelScopeType.DM) {
          const otherParticipant = participants.find(p => p.userId !== userId);
          // If no other participant, this is a self-DM - use current user info
          if (otherParticipant?.userId) {
            partnerInfo = userMap.get(otherParticipant.userId) || null;
          } else if (participants.some(p => p.userId === userId)) {
            // Self-DM case - return current user info
            partnerInfo = userMap.get(userId) || null;
          }
        }

        let participantsName = null;
        if (channel.scopeType === ChannelScopeType.GROUP_DM) {
          const otherParticipants = participants.filter(p => p.userId !== userId);
          participantsName = otherParticipants
            .map(p => userMap.get(p.userId)?.name)
            .filter(Boolean);
        }

        return {
          id: channel.id,
          name: channel.name,
          scopeType: channel.scopeType,
          description: channel.description,
          visibility: channel.visibility,
          createdBy: channel.createdBy,
          conversationCount: conversations.length,
          participantCount: participants.length,
          unreadCount,
          lastActivityAt: channelStatsMap.get(channel.id)?.lastActivityAt ?? channel.createdAt,
          createdAt: channel.createdAt,
          userRole: participation?.role,
          isMember: true, // Always true for DMs
          partner: partnerInfo, // Partner user info for frontend
          participantsName: participantsName
        };
      });

      // Sort DMs by last activity
      dmChannelsWithCounts.sort((a, b) =>
        new Date(b.lastActivityAt || b.createdAt).getTime() -
        new Date(a.lastActivityAt || a.createdAt).getTime()
      );

      return {
        channels: dmChannelsWithCounts,
        total: dmChannelsWithCounts.length };
    } catch (error) {
      logger.error('Error getting user DMs:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  // POST /api/users/me/dms - Create a new DM (1-on-1 or group)
  createNewDM = controller(api.users.createDm, { invalidRequest: () => new ContractError(400, DM_PARTICIPANTS_REQUIRED) }, async (input, reply) => {
    try {
      const currentUserId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const { participantIds, message, forwardedMessage, silent }: {
        participantIds: string[],
        message?: string,
        forwardedMessage?: { originalMessageId: string; optionalMessage?: string }
        silent?: boolean } = input.body as never;

      // When a DM is auto-created without an initial message, keep it hidden from
      // the creator's list until the first message is actually sent.
      const shouldHideCreator = Boolean(silent) && !message && !forwardedMessage;

      // Validate participantIds
      if (!participantIds || !Array.isArray(participantIds) || participantIds.length === 0) {
        throw new ContractError(400, DM_PARTICIPANTS_REQUIRED);
      }

      // Get DM project ID for this workspace
      const dmProjectId = await this.projectRepository.getDMProjectId(workspaceId);
      if (!dmProjectId) {
        throw new ContractError(500, { error: 'DM project not found for workspace' });
      }

      // Remove duplicates
      const uniqueParticipantIds = [...new Set(participantIds)];

      // Check if this is a self-DM (only current user in participantIds)
      const isSelfDm = uniqueParticipantIds.length === 1 && uniqueParticipantIds[0] === currentUserId;

      if (uniqueParticipantIds.length === 0) {
        throw new ContractError(400, {
          error: 'No valid participants provided',
          details: 'Cannot create DM with empty participant list'
        });
      }

      // For non-self-DMs, filter out current user from other participants
      const otherParticipantIds = isSelfDm ? [] : uniqueParticipantIds.filter(id => id !== currentUserId);

      // Validate that we have valid participants (either self-DM or at least one other user)
      if (!isSelfDm && otherParticipantIds.length === 0) {
        throw new ContractError(400, {
          error: 'No valid participants provided',
          details: 'Cannot create DM with empty participant list'
        });
      }

      // Check participant limit (9 others + 1 creator = 10 max)
      if (!isSelfDm && otherParticipantIds.length > 9) {
        throw new ContractError(400, {
          error: 'Too many participants',
          details: 'Maximum 9 participants allowed (10 total including creator)',
          maxParticipants: 9
        });
      }

      // Scope participants to the caller's workspace, taken from the session rather
      // than the request body, so a caller-supplied id cannot reference a user
      // outside it.
      const participantUsers: DbUser[] = [];
      if (!isSelfDm) {
        for (const participantId of otherParticipantIds) {
          const user = await this.userRepository.findByIdInWorkspace(participantId, workspaceId);
          if (!user || user.status !== 'ACTIVE') {
            throw new ContractError(404, {
              error: 'Participant not found or inactive',
              userId: participantId
            });
          }
          participantUsers.push(user);
        }
      }

      // Handle self-DM case
      if (isSelfDm) {
        // Check if self-DM already exists
        const existingSelfDm = await this.channelRepository.getDMChannel(currentUserId, currentUserId);
        if (existingSelfDm) {
          const conversations = await this.conversationRepository.getChannelConversations(existingSelfDm.id);
          const participants = await this.channelParticipantRepository.getChannelParticipants(existingSelfDm.id);
          const unreadCount = await unreadService.getUnreadCountForChannel(existingSelfDm.id, currentUserId);

          // Send message or forwarded message if provided, even for existing self-DM
          let initialConversation = null;
          if (forwardedMessage) {
            initialConversation = await this.sendForwardedMessage(existingSelfDm.id, currentUserId, forwardedMessage);
          } else if (message && message.trim()) {
            initialConversation = await this.sendInitialMessage(existingSelfDm.id, currentUserId, message);
          }

          const currentUserInfo = await this.getUserInfo(currentUserId);
          const selfDmStats = await db.channelStats.findUnique({ where: { channelId: existingSelfDm.id } });

          return {
            message: 'Self-DM channel already exists',
            id: existingSelfDm.id,
            name: existingSelfDm.name,
            scopeType: existingSelfDm.scopeType,
            description: existingSelfDm.description,
            visibility: existingSelfDm.visibility,
            conversationCount: initialConversation ? conversations.length + 1 : conversations.length,
            participantCount: participants.length,
            unreadCount,
            lastActivityAt: selfDmStats?.lastActivityAt ?? existingSelfDm.createdAt,
            createdAt: existingSelfDm.createdAt,
            isExisting: true,
            isSelfDm: true,
            targetUser: {
              id: currentUserInfo.id,
              name: currentUserInfo.name,
              email: currentUserInfo.email,
              picture: currentUserInfo.picture
            },
            initialConversation
          };
        }

        // Create new self-DM
        const channelData: CreateChannelInput = {
          scopeType: ChannelScopeType.DM,
          name: currentUserId,
          description: 'Saved messages',
          visibility: ChannelVisibility.PRIVATE,
          createdBy: currentUserId,
          projectId: dmProjectId,
          workspaceId,
        };

        const channel = await this.channelRepository.create(channelData);

        // Add current user as the only participant
        await this.channelParticipantRepository.addParticipant(channel.id, currentUserId, ChannelRole.ADMIN);

        // If message or forwarded message is provided, create initial conversation and message
        let initialConversation = null;
        if (forwardedMessage) {
          initialConversation = await this.sendForwardedMessage(channel.id, currentUserId, forwardedMessage);
        } else if (message && message.trim()) {
          initialConversation = await this.sendInitialMessage(channel.id, currentUserId, message);
        }

        const currentUserInfo = await this.getUserInfo(currentUserId);

        const response = {
          message: 'Self-DM channel created successfully',
          id: channel.id,
          name: channel.name,
          scopeType: channel.scopeType,
          description: channel.description,
          visibility: channel.visibility,
          conversationCount: initialConversation ? 1 : 0,
          participantCount: 1,
          unreadCount: 0,
          lastActivityAt: channel.createdAt,
          createdAt: channel.createdAt,
          isSelfDm: true,
          targetUser: {
            id: currentUserInfo.id,
            name: currentUserInfo.displayName || currentUserInfo.name,
            email: currentUserInfo.email,
            picture: currentUserInfo.picture
          },
          isExisting: false,
          initialConversation
        };

        // Queue Vespa job in background for self-DM
        vespaQueue.addJob({
          schema: channelSchema,
          jobType: "feed",
          docId: channel.id,
          userId: currentUserId,
          workspaceId: workspaceId,
        }).catch(error => {
          logger.error('Error queuing Vespa job for self-DM:', error);
        });
        reply.status(201);
        return response;
      }

      // Determine scope type and handle accordingly
      const isOneOnOne = otherParticipantIds.length === 1;

      if (isOneOnOne) {
        // Handle 1-on-1 DM (existing logic)
        const targetUserId = otherParticipantIds[0];
        const targetUser = participantUsers[0];

        // Check if DM already exists
        const existingDM = await this.channelRepository.getDMChannel(currentUserId, targetUserId);
        if (existingDM) {
          const conversations = await this.conversationRepository.getChannelConversations(existingDM.id);
          const participants = await this.channelParticipantRepository.getChannelParticipants(existingDM.id);
          const unreadCount = await unreadService.getUnreadCountForChannel(existingDM.id, currentUserId);

          // Send message or forwarded message if provided, even for existing DM
          let initialConversation = null;
          if (forwardedMessage) {
            initialConversation = await this.sendForwardedMessage(existingDM.id, currentUserId, forwardedMessage);
          } else if (message && message.trim()) {
            initialConversation = await this.sendInitialMessage(existingDM.id, currentUserId, message);
          }

          const existingDMStats = await db.channelStats.findUnique({ where: { channelId: existingDM.id } });

          return {
            message: 'DM channel already exists',
            id: existingDM.id,
            name: existingDM.name,
            scopeType: existingDM.scopeType,
            description: existingDM.description,
            visibility: existingDM.visibility,
            projectId: existingDM.projectId,
            conversationCount: initialConversation ? conversations.length + 1 : conversations.length,
            participantCount: participants.length,
            unreadCount,
            lastActivityAt: existingDMStats?.lastActivityAt ?? existingDM.createdAt,
            createdAt: existingDM.createdAt,
            isExisting: true,
            targetUser: {
              id: targetUser.id,
              name: targetUser.displayName || targetUser.name,
              email: targetUser.email,
              picture: targetUser.picture
            },
            initialConversation
          };
        }

        const v = [targetUserId, currentUserId];

        // Create new 1-on-1 DM
        const channelData: CreateChannelInput = {
          scopeType: ChannelScopeType.DM,
          name: v.sort().join(","),
          description: `Direct message between ${await this.getUserInfo(currentUserId).then(u => u.displayName || u.name)} and ${targetUser.displayName || targetUser.name}`,
          visibility: ChannelVisibility.PRIVATE,
          createdBy: currentUserId,
          projectId: dmProjectId,
          workspaceId };

        const channel = await this.channelRepository.create(channelData);

        // Add participants - creator sees DM immediately unless this is a silent auto-create
        // without an initial message, in which case the channel is hidden until the first
        // message is sent.
        await this.channelParticipantRepository.addParticipant(
          channel.id,
          currentUserId,
          ChannelRole.ADMIN,
          shouldHideCreator,
        );
        await this.channelParticipantRepository.addParticipant(channel.id, targetUserId, ChannelRole.MEMBER, true);

        // If message or forwarded message is provided, create initial conversation and message using helper method
        let initialConversation = null;
        if (forwardedMessage) {
          initialConversation = await this.sendForwardedMessage(channel.id, currentUserId, forwardedMessage);
        } else if (message && message.trim()) {
          initialConversation = await this.sendInitialMessage(channel.id, currentUserId, message);
        }

        const response = {
          message: 'DM channel created successfully',
          id: channel.id,
          name: channel.name,
          scopeType: channel.scopeType,
          description: channel.description,
          visibility: channel.visibility,
          conversationCount: initialConversation ? 1 : 0,
          participantCount: 2,
          unreadCount: 0,
          lastActivityAt: channel.createdAt,
          createdAt: channel.createdAt,
          targetUser: {
            id: targetUser.id,
            name: targetUser.displayName || targetUser.name,
            email: targetUser.email,
            picture: targetUser.picture
          },
          isExisting: false,
          initialConversation
        };

        // Queue Vespa job in background for DM - worker will handle all processing
        vespaQueue.addJob({
          schema: channelSchema,
          jobType: "feed",
          docId: channel.id,
          userId: currentUserId,
          workspaceId: workspaceId }).catch(error => {
          logger.error('Error queuing Vespa job for DM:', error);
        });
        reply.status(201);
        return response;
      } else {
        // Handle Group DM
        const allMemberIds = [currentUserId, ...otherParticipantIds].sort();

        // Check for existing group DM with same members
        const existingGroupDM = await this.channelRepository.getGroupChannelByMembers(allMemberIds);
        if (existingGroupDM) {
          const conversations = await this.conversationRepository.getChannelConversations(existingGroupDM.id);
          const participants = await this.channelParticipantRepository.getChannelParticipants(existingGroupDM.id);
          const unreadCount = await unreadService.getUnreadCountForChannel(existingGroupDM.id, currentUserId);

          // Get participant user info
          const participantDetails = await Promise.all(
            participants.map(async (p) => ({
              userId: p.userId,
              role: p.role,
              joinedAt: p.joinedAt,
              user: await this.getUserInfo(p.userId),
            }))
          );

          // Send message or forwarded message if provided, even for existing Group DM
          let initialConversation = null;
          if (forwardedMessage) {
            initialConversation = await this.sendForwardedMessage(existingGroupDM.id, currentUserId, forwardedMessage);
          } else if (message && message.trim()) {
            initialConversation = await this.sendInitialMessage(existingGroupDM.id, currentUserId, message);
          }

          const existingGroupDMStats = await db.channelStats.findUnique({ where: { channelId: existingGroupDM.id } });

          return {
            message: 'Group DM already exists',
            id: existingGroupDM.id,
            name: existingGroupDM.name,
            scopeType: existingGroupDM.scopeType,
            description: existingGroupDM.description,
            visibility: existingGroupDM.visibility,
            projectId: existingGroupDM.projectId,
            conversationCount: initialConversation ? conversations.length + 1 : conversations.length,
            participantCount: participants.length,
            unreadCount,
            lastActivityAt: existingGroupDMStats?.lastActivityAt ?? existingGroupDM.createdAt,
            createdAt: existingGroupDM.createdAt,
            participants: participantDetails,
            isExisting: true,
            initialConversation
          };
        }

        const titleForGroupDms = allMemberIds.sort().join(",");

        // Create new group DM
        const channelData: CreateChannelInput = {
          scopeType: ChannelScopeType.GROUP_DM,
          name: titleForGroupDms,
          visibility: ChannelVisibility.PRIVATE,
          createdBy: currentUserId,
          projectId: dmProjectId,
          workspaceId };

        const channel = await this.channelRepository.create(channelData);

        // Add all participants - creator sees DM immediately unless this is a silent auto-create
        // without an initial message, in which case the channel is hidden until the first
        // message is sent.
        await this.channelParticipantRepository.addParticipant(
          channel.id,
          currentUserId,
          ChannelRole.ADMIN,
          shouldHideCreator,
        );

        const participantAddResults = [];
        for (const participantId of uniqueParticipantIds) {
          await this.channelParticipantRepository.addParticipant(channel.id, participantId, ChannelRole.MEMBER, true);
          participantAddResults.push({
            userId: participantId,
            user: participantUsers.find(u => u.id === participantId),
            role: 'MEMBER'
          });
        }

        // Add creator info
        const allParticipantDetails = [
          {
            userId: currentUserId,
            user: await this.getUserInfo(currentUserId),
            role: 'ADMIN'
          },
          ...participantAddResults
        ];

        // If message or forwarded message is provided, create initial conversation and message using helper method
        let initialConversation = null;
        if (forwardedMessage) {
          initialConversation = await this.sendForwardedMessage(channel.id, currentUserId, forwardedMessage);
        } else if (message && message.trim()) {
          initialConversation = await this.sendInitialMessage(channel.id, currentUserId, message);
        }

        const response = {
          message: 'Group DM created successfully',
          id: channel.id,
          name: channel.name,
          scopeType: channel.scopeType,
          description: channel.description,
          visibility: channel.visibility,
          conversationCount: initialConversation ? 1 : 0,
          participantCount: allMemberIds.length,
          unreadCount: 0,
          lastActivityAt: channel.createdAt,
          createdAt: channel.createdAt,
          participants: allParticipantDetails,
          isExisting: false,
          initialConversation
        };

        // Queue Vespa job in background for Group DM - worker will handle all processing
        vespaQueue.addJob({
          schema: channelSchema,
          jobType: "feed",
          docId: channel.id,
          userId: currentUserId,
          workspaceId: workspaceId }).catch(error => {
          logger.error('Error queuing Vespa job for Group DM:', error);
        });
        reply.status(201);
        return response;
      }
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error creating DM:', error);

      if (error instanceof Error && error.message.includes('already exists in organization')) {
        throw new ContractError(409, {
          error: 'DM_ALREADY_EXISTS',
          message: 'A DM channel already exists'
        });
      }

      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  getDmHistoryPreview = controller(api.users.dmHistoryPreview, async (input) => {
    try {
      const currentUserId = input.user!.id;
      const { channelId } = input.params;
      const sinceParam = typeof input.query.since === 'string' ? Number(input.query.since) : NaN;
      const limitParam = typeof input.query.limit === 'string' ? Number(input.query.limit) : NaN;

      const since = Number.isFinite(sinceParam) ? new Date(sinceParam) : null;
      const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 50) : 20;

      const { conversations, total } = await groupDmParticipantService.getHistoryPreview({
        channelId,
        currentUserId,
        since,
        limit,
      });

      return { conversations, total };
    } catch (error) {
      if (error instanceof AppError) {
        throw new ContractError(error.statusCode, { error: error.message });
      }
      logger.error('Error building DM history preview:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  addGroupDmParticipants = controller(api.users.addDmParticipants, async (input, reply) => {
    try {
      const currentUserId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const { channelId } = input.params;
      const body: AddGroupDmParticipantsRequest = input.body;

      const result = await groupDmParticipantService.addParticipants({
        channelId,
        currentUserId,
        workspaceId,
        userIds: body.userIds,
        historyScope: normalizeHistoryScope(body),
      });

      const movedHistory = result.conversationsMoved > 0;

      if (result.addedParticipants.length > 0 || movedHistory) {
        const authData = await this.getUserInfo(currentUserId);
        try {
          // A brand-new group announces the people. Merging into an existing one announces the
          // move instead, since its members were already there — and only if anything moved.
          if (!result.isExisting) {
            await this.sendAddAndRemoveParticipantsSystemMessage(
              result.channelId,
              result.addedParticipants,
              authData,
              'participants_added'
            );
          } else if (movedHistory) {
            await this.sendAddAndRemoveParticipantsSystemMessage(
              result.channelId,
              [],
              authData,
              'conversation_moved_target'
            );
          }
          if (movedHistory) {
            await this.sendAddAndRemoveParticipantsSystemMessage(
              result.sourceChannelId,
              result.destinationMembers,
              authData,
              'conversation_moved_source',
              {
                movedEverything: result.movedEverything,
                destinationChannelId: result.channelId,
              }
            );
          }
        } catch (error) {
          // Message can carry user-supplied names; strip newlines so it can't forge log lines.
          const message = (error instanceof Error ? error.message : String(error)).replace(/\n|\r/g, ' ');
          logger.error('Failed to post add-people system messages', { error: message });
        }

        const handler = new ChannelParticipantsSideEffectHandler({
          userID: currentUserId,
          workspaceId: input.user!.workspaceId,
          role: input.user!.role,
          orgRole: input.user!.orgRole,
          memberId: input.user!.memberId });
        // Awaited so "added" lands before the mention the client's prompt delete delivers next.
        await Promise.all(result.addedParticipants.map(participant =>
          handler.onInsert({
            entityId: participant.participantId,
            entityType: 'channel_participants',
            operation: 'insert'
          }).catch(err => logger.error('Side-effect handler error: channel_participants onInsert', err))
        ));
      }

      const response: AddGroupDmParticipantsResponse = {
        channelId: result.channelId,
        isExisting: result.isExisting,
        participantsAdded: result.participantsAdded,
        conversationsMoved: result.conversationsMoved,
        message: result.message,
      };

      reply.status(result.isExisting ? 200 : 201);
      return response;
    } catch (error) {
      if (error instanceof AppError) {
        throw new ContractError(error.statusCode, { error: error.message });
      }
      logger.error('Error adding GROUP_DM participants:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });
}

/** The shared instance the typed routes (api/routes.ts) mount: the DM history preview and add-people routes. */
export const channelController = new ChannelController();
