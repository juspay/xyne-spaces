import { v4 as uuidv4 } from 'uuid';
import { clawUserTokensEnabled, mintClawUserToken } from '@/services/clawUserToken';
import { BaseSideEffectHandler } from '../base-handler';
import type { SideEffectJobConfig, MessagePreviousValue } from '../types';
import { getSlashCommandArtifactDefinition } from '@xyne/shared';
import { botMentionQuestionHtmlTemplate, joinTextTemplate, messagePreviewMdTemplate } from '@xyne/spec';
import { derive, type UnreadableString } from '@xyne/spec';
import { composeSafe, matchKeywordsSafe } from '@/services/encryption/unreadableBuilder';
import { composeNotificationPreview } from '@/services/encryption/notificationPreview';
import { readRowFacts, type RowFacts } from '@/database/readFacts';

/**
 * The content facts the message side effects decide on (the content is sealed): the send
 * contract's, plus the slash-command artifact and the forward's original message and note mentions.
 * Read from the stored row, so server-written messages (no job facts) get them too.
 */
const MESSAGE_CONTENT_FACTS = {
  content: {
    userIds: derive.userIds,
    groupIds: derive.groupIds,
    handles: derive.handles,
    mentionsChannel: derive.mentionsChannel,
    mentionsHere: derive.mentionsHere,
    firstUrl: derive.firstUrl,
    prLinks: derive.prLinks,
    slashArtifactCommand: derive.slashArtifactCommand,
    forwardedMessageId: derive.forwardedMessageId,
    forwardedOptionalTextUserIds: derive.forwardedOptionalTextUserIds,
    forwardedOptionalTextGroupIds: derive.forwardedOptionalTextGroupIds,
  },
} as const;
type MessageContentFacts = NonNullable<RowFacts<(typeof MESSAGE_CONTENT_FACTS)>['content']>;
/** What mention resolution reads (extractAllUsersForNotificationFromDerived). */
type MentionFacts = Pick<MessageContentFacts, 'userIds' | 'groupIds' | 'handles' | 'mentionsChannel' | 'mentionsHere'>;

/** No mentions: the facts of empty content. */
const NO_MENTIONS: MentionFacts = { userIds: [], groupIds: [], handles: [], mentionsChannel: false, mentionsHere: false };
import { db } from '@/database/client';
import {
  findCallForLinkPreview,
  findMessageMobileNotificationRecipients,
  findSenderThreadBroadcastPreference,
  writeMessageLinkPreview,
} from '@/bypassAcl/workspace/zero';
import { config } from '@/config/env';
import { activityService } from '@/services/activity/activityService';
import { notificationService } from '@/services/notificationService';
import { slackService } from '@/services/slackService';
import { handleUnreadCount } from '@/zero/utils/unreadCountUtlis';
import { vespaQueue } from '@/queues/vespaQueue';
import { radarExecutionQueue } from '@/queues/radarExecutionQueue';
import { proactiveEpisodeQueue } from '@/queues/proactiveEpisodeQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { isSupportedMimeType } from '@/services/fileProcessor';
import {
  extractAllUsersForNotificationFromDerived,
  getChannelParticipantsForMention,
  getOnlineChannelParticipants,
} from '@/utils/mentionUtils';
import { userActivityTrackingService } from '@/services/userActivityTrackingService';
import { logger } from '@/utils/logger';
import { emitMessageReceived } from '@/automations/triggers/message-received.trigger';
import { activityTrackingService } from '@/services/activityTrackingService';
import { Platform,
  serializeLinkPreviewMd,
  type LinkPreviewData,
  serializeCallPreviewMd,
  type MessagePreviewData,
  type TicketPreviewSnapshot,
  ActivityClassification,
  ActivityClassificationJobType,
  AttachmentEntityType,
  CallType,
  ChannelScopeType,
  NotificationType,
  UserStatus,
  UserType, MessageType } from '@xyne/shared';
import { handleEventSubscriptionsForUsers } from '@/apps/core/eventSubscriptionUtils';
import { BaseAppEvent, AppEventType, AppMentionEventPayload, DMEventPayload, UserMentionedEventPayload } from '@/apps/types';
import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
import { syncMessageArtifact } from '@/database/repositories/messageArtifactRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { InstalledAppsRepository } from '@/database/repositories/installedAppsRepository';
import { extractInternalUrl, parseInternalUrl, extractFirstUrl, extractCallLink } from '@/utils/urlUtils';
import { linkPreviewService } from '@/services/linkPreviewService';
import { botCatalog } from '@/bots/unified/catalog/bot-catalog';
import { extractBotMentions, executeBotForMention, CHAT_ENABLED_BOT_IDS } from '@/services/bots';
import { getSlackRecipientEmails } from '@/utils/notificationHelper';
import type { BotDefinition } from '@/bots/unified/types/unified-bot';
import { messageMetadataService } from '@/services/messageMetadataService';
import { prefetchFilterData, type PrefetchedFilterData } from '@/services/notificationFilterService';
// Disabled (LLM)
// import { getOrGenerateThreadSummary, isThreadSummaryEnabledForChannel, hasPendingRecommendations } from '@/services/threadSummaryService';
import { prCheckApprovalService } from '@/services/prCheckApprovalService';
import {
  appMentionPayload,
  deliverMentionsToAddedMembers,
  mentionActivities,
  mentionRecipients,
  notifyMentioned,
} from './mention-delivery';
import { channelsDeskTicketForConversation } from '@/bypassAcl/channelsDeskServices';

const messageAttachmentRepository = new MessageAttachmentRepository();
const channelRepository = new ChannelRepository();
const installedAppsRepository = new InstalledAppsRepository();

/**
 * A notification's readable text. The content is sealed, so this names only the kind of message
 * (a slash-command artifact by its badge); the message's own text travels beside it as the
 * sealed preview (composeNotificationPreview).
 */
function getNotificationPreviewContent(
  _content: unknown,
  msgType: string,
  hasAttachment: boolean,
  artifactBadge?: string | null,
): string {
  if (artifactBadge) return `${artifactBadge} slash command posted`;
  if (msgType === 'FORWARDED') return hasAttachment ? 'Forwarded an attachment' : 'Forwarded a message';
  return hasAttachment ? 'Sent an attachment' : 'Sent a message';
}


export function formatDmChannelName(names: string[], maxVisible: number = 2): string {
  const visible = names.slice(0, maxVisible);
  const remainder = names.length - visible.length;
  if (remainder === 0) {
    return visible.join(', ');
  }
  const suffix = remainder === 1 ? 'and 1 other' : `and ${remainder} others`;
  return `${visible.join(', ')} ${suffix}`;
}


/** The previous content's facts: carried by a queued job (contentFacts), else derived from the sealed content. */
async function previousContentFacts(
  previousValue: MessagePreviousValue,
  workspaceId: string,
): Promise<{ slashArtifactCommand: string | null; textDigest: string | null } | null> {
  if (previousValue.contentFacts) return previousValue.contentFacts;
  if (previousValue.content === undefined) return null;
  const facts = await readRowFacts(
    'Message',
    { content: previousValue.content },
    { content: { slashArtifactCommand: derive.slashArtifactCommand, textDigest: derive.textDigest } },
    workspaceId,
  );
  return { slashArtifactCommand: facts.content?.slashArtifactCommand ?? null, textDigest: facts.content?.textDigest ?? null };
}

export class MessagesSideEffectHandler extends BaseSideEffectHandler {
  async onInsert(job: SideEffectJobConfig): Promise<void> {
    const { entityId: messageId } = job;

    logger.info('[SIDE-EFFECT] Message insert side effect triggered', { messageId });

    const message = await db.message.findUnique({
      where: { messageId },
      select: {
        messageId: true,
        senderId: true,
        content: true,
        conversationId: true,
        msgType: true,
        hasAttachment: true,
        createdAt: true,
        isDeleted: true,
        visibleTo: true,
      },
    });

    if (!message) {
      return;
    }

    if (message.msgType === MessageType.SYSTEM) {
      const conversation = await db.conversation.findUnique({
        where: { conversationId: message.conversationId },
        select: { initialMessageId: true },
      });
      const isReply =
        !message.isDeleted &&
        conversation?.initialMessageId != null &&
        conversation.initialMessageId !== message.messageId;
      if (isReply) {
        try {
          await db.conversationParticipant.updateMany({
            where: {
              conversationId: message.conversationId,
              OR: [{ lastReplyAt: null }, { lastReplyAt: { lt: message.createdAt } }],
            },
            data: { lastReplyAt: message.createdAt },
          });
          logger.info('[MessagesSideEffect] Updated lastReplyAt for SYSTEM reply', {
            conversationId: message.conversationId,
          });
        } catch (error) {
          logger.error('[MessagesSideEffect] Failed to update lastReplyAt for SYSTEM reply:', {
            conversationId: message.conversationId,
            error,
          });
        }
      }
      return;
    }

    // For one person: nobody else, no app and no automation hears of it.
    if (message.visibleTo) {
      await this.notifyViewer(message, message.visibleTo);
      return;
    }

    // The content is sealed: everything below decides on its facts.
    const contentFacts: MessageContentFacts | undefined = (
      await readRowFacts('Message', message, MESSAGE_CONTENT_FACTS, this.ctx.workspaceId)
    ).content;

    // Resolve link preview asynchronously (fire-and-forget)
    // Tries internal app link first, then external OG preview, from the first URL.
    const linkPreviewSource = contentFacts?.firstUrl ?? null;
    if (linkPreviewSource && message.msgType === MessageType.USER) {
      this.resolveLinkPreview(message.messageId, message.conversationId, linkPreviewSource).catch(error => {
        logger.error('[MessagesSideEffect] Failed to resolve link preview:', {
          messageId,
          error: error,
        });
      });
    }

    const conversation = await db.conversation.findUnique({
      where: { conversationId: message.conversationId },
      select: {
        channelId: true,
        workspaceId: true,
        initialMessageId: true,
        // Radar keys a DM's window on its channel, and the queue needs that
        // key at add time — read here rather than costing the message path
        // a second lookup.
        channel: { select: { scopeType: true, agentProactivityMode: true } },
      },
    });

    // Radar execution engine: fire-and-forget signal. enqueueThread never
    // throws and no-ops unless ENABLE_RADAR_EXECUTION=true, so this can never
    // block or fail the message path.
    if (conversation?.channelId) {
      void radarExecutionQueue.enqueueThread({
        conversationId: message.conversationId,
        channelId: conversation.channelId,
        scopeType: conversation.channel?.scopeType ?? null,
      });
    }

    // Agent proactivity: whether an agent answers this without a mention. Only channels
    // that turned it on, decided in the worker; schedule never throws.
    if (conversation?.channel && conversation.channel.agentProactivityMode !== 'OFF') {
      void proactiveEpisodeQueue.schedule({ type: 'message', messageId }, Date.now());
    }

    userActivityTrackingService.trackMessageSent(this.ctx.userID, {
      messageId,
      ...(conversation?.channelId && { channelId: conversation.channelId }),
      hasAttachment: message.hasAttachment,
    }).catch(error => {
      logger.error('[UserActivityTracking] Failed to track message sent activity:', {
        messageId,
        error: error,
      });
    });

    if (!conversation?.channelId) {
      return;
    }

    const { senderId, content, conversationId } = message;
    const { channelId } = conversation;

    // Replies fan out too; only automations with `includeReplies` act on them.
    void emitMessageReceived({
      messageId: message.messageId,
      conversationId,
      channelId,
      msgType: message.msgType as MessageType,
      userId: senderId,
      isReply: conversation.initialMessageId !== message.messageId,
    });
    if (conversation.initialMessageId === message.messageId) {
      // A new thread in a channel that feeds a Channels desk gets a desk ticket.
      channelsDeskTicketForConversation(conversation.workspaceId, conversationId).catch(error => {
        logger.error('[MessagesSideEffect] Channels desk ticket failed:', { conversationId, error });
      });
    }

    const [channel, sender, channelParticipantsRaw, userPreference] = await Promise.all([
      db.channel.findUnique({
        where: { id: channelId },
        select: { name: true, scopeType: true }
      }),
      db.user.findUnique({
        where: { id: senderId },
        select: { name: true, displayName: true, userType: true, picture: true }
      }),
      db.channelParticipant.findMany({
        where: { channelId },
        select: { userId: true }
      }),
      // Keyed on the sender rather than the ambient user, so it runs above the caller's own scope.
      findSenderThreadBroadcastPreference(senderId),
    ]);

    const participantUserIds = channelParticipantsRaw.map(p => p.userId);
    const users = await db.user.findMany({
      where: { id: { in: participantUserIds } },
      select: { id: true, email: true, name: true, displayName: true, userType: true, status: true }
    });
    const appUserIds = users.filter(u => u.userType === UserType.APP || u.userType === UserType.AGENT).map(u => u.id);

    // Top-level user message with a Bitbucket PR link in a regular channel:
    // post the "Run PR Check" button in this thread (gated on the Varys bot
    // being a channel participant, checked inside the service). Lets devs
    // trigger PR checks in -merge channels without duplicating the ticket.
    // Only the FIRST PR link in a message gets a button — one PR per post is
    // the expected flow; post additional PRs as separate messages.
    if (
      conversation.initialMessageId === message.messageId &&
      message.msgType === 'USER' &&
      sender != null &&
      sender.userType !== UserType.APP &&
      sender.userType !== UserType.AGENT &&
      channel?.scopeType === ChannelScopeType.DEFAULT &&
      (contentFacts?.prLinks.length ?? 0) > 0
    ) {
      prCheckApprovalService
        .postApprovalButtonForPrLinkMessage({
          messageId: message.messageId,
          conversationId,
          channelId,
          senderId,
          // Extracted PR URLs stand in for the sealed content; the host check still runs.
          content: (contentFacts?.prLinks ?? []).join(' '),
          workspaceId: this.ctx.workspaceId,
        })
        .catch(error => {
          logger.error('[MessagesSideEffect] Failed to post PR check button for PR link message:', {
            messageId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
    const inactiveUserIds = new Set(users.filter(u => u.status !== UserStatus.ACTIVE).map(u => u.id));

    const userMap = new Map(users.map(u => [u.id, u]));
    const channelParticipants = channelParticipantsRaw.map(p => ({
      userId: p.userId,
      user: {
        email: userMap.get(p.userId)?.email || '',
        name: userMap.get(p.userId)?.displayName || userMap.get(p.userId)?.name || ''
      }
    }));

    const channelName = channel?.name || 'Unknown Channel';
    const senderName = sender?.displayName || sender?.name || 'Someone';
    // Which commands may address the whole channel is decided by the server-side
    // registry keyed on the command id — never by anything the sending client
    // wrote into message content.
    const artifactDefinition = getSlashCommandArtifactDefinition(contentFacts?.slashArtifactCommand);
    const cleanContent = getNotificationPreviewContent(content, message.msgType, message.hasAttachment, artifactDefinition?.badge);
    const preview = await composeNotificationPreview({ content, msgType: message.msgType, hasAttachment: message.hasAttachment }, this.ctx.workspaceId);
    const artifactBroadcastsToChannel = artifactDefinition?.notifiesChannel ?? false;
    if (artifactDefinition) {
      await syncMessageArtifact(db, messageId);
    }
    const isDMChannel = channel?.scopeType === ChannelScopeType.DM || channel?.scopeType === ChannelScopeType.GROUP_DM;
    const isOneToOneDM = channel?.scopeType === ChannelScopeType.DM;
    const isReply = conversation.initialMessageId && conversation.initialMessageId !== messageId;
    const allowThreadBroadcastMentions = userPreference?.allowThreadBroadcastMentions ?? false;

    // A forward mentions only through the forwarder's note; other messages through their content.
    const mentionFacts: MentionFacts =
      message.msgType === MessageType.FORWARDED
        ? {
            ...NO_MENTIONS,
            userIds: contentFacts?.forwardedOptionalTextUserIds ?? [],
            groupIds: contentFacts?.forwardedOptionalTextGroupIds ?? [],
          }
        : contentFacts ?? NO_MENTIONS;
    // Channel-addressing artifacts reach the channel from inside a thread too:
    // an incident is the case the thread-broadcast restriction exists to allow.
    const allowBroadcastExpansion =
      artifactBroadcastsToChannel || !isReply || allowThreadBroadcastMentions;
    const specialMentions = allowBroadcastExpansion
      ? { hasChannel: mentionFacts.mentionsChannel, hasHere: mentionFacts.mentionsHere }
      : { hasChannel: false, hasHere: false };
    // Reuses the @channel pipeline wholesale: mention-tier notification
    // filtering, per-user activities, and thread-aware action URLs all follow.
    // Describes the message, not each recipient. Never pass it for personally
    // mentioned users — it would subject them to the @channel/@here mute.
    const mentionType =
      artifactBroadcastsToChannel || specialMentions.hasChannel
        ? '@channel'
        : specialMentions.hasHere
          ? '@here'
          : undefined;

    if (!isDMChannel) {
      // Emit a synthetic MESSAGE/SENT activity event.
      // This flows through activityTrackingService -> nudge framework.
      // Fires for both parent messages and replies to enable link-paste detection.
      void activityTrackingService.saveActivityEvent({
        user_id: senderId,
        session_id: `side-effect-${messageId}`,
        event_category: 'MESSAGE',
        event_name: 'SENT',
        url: '',
        trigger_type: 'SYSTEM',
        platform: Platform.WEB,
        timestamp: Date.now(),
        context_metadata: {
          messageId,
          conversationId,
          channelId,
          senderId,
        },
      });

      // Emit MESSAGE.FORWARDED for forwarded messages
      if (message.msgType === MessageType.FORWARDED) {
        const originalMessageId = contentFacts?.forwardedMessageId ?? undefined;

        if (originalMessageId) {
          void activityTrackingService.saveActivityEvent({
            user_id: senderId,
            session_id: `side-effect-${messageId}`,
            event_category: 'MESSAGE',
            event_name: 'FORWARDED',
            url: '',
            trigger_type: 'SYSTEM',
            platform: Platform.WEB,
            timestamp: Date.now(),
            context_metadata: {
              messageId,
              originalMessageId,
              conversationId,
              channelId,
              senderId,
            },
          });
        }
      }
    }

    if (isReply && conversationId) {
      try {
        await db.conversationParticipant.updateMany({
          where: {
            conversationId,
            OR: [{ lastReplyAt: null }, { lastReplyAt: { lt: message.createdAt } }],
          },
          data: { lastReplyAt: message.createdAt },
        });
        logger.info('[MessagesSideEffect] Updated lastReplyAt for conversation participants', {
          conversationId,
        });
      } catch (error) {
        logger.error('[MessagesSideEffect] Failed to update lastReplyAt for participants:', {
          conversationId,
          error: error,
        });
      }
    }

    if (isDMChannel && channel) {
      const memberNames = channelParticipants
        .filter(p => channel.scopeType === ChannelScopeType.DM ? p.userId !== senderId : true)
        .map(p => p.user.name || 'Unknown');
      const dmChannelName = formatDmChannelName(memberNames);

      const dmPrefetchedData = channelParticipants.length > 0
        ? await prefetchFilterData(channelParticipants.map(p => p.userId), channelId).catch(e => {
            logger.error('[MessagesSideEffect] Failed to prefetch filter data for DM', { error: e });
            return undefined;
          })
        : undefined;

      await this.handleDMChannelMessage(
        messageId,
        conversationId,
        channelId,
        senderId,
        appUserIds,
        dmChannelName || 'Direct Message',
        senderName,
        sender?.picture ?? '',
        cleanContent,
        content,
        conversation.initialMessageId,
        channelParticipants,
        mentionType,
        message.createdAt,
        channel.scopeType as ChannelScopeType,
        message.hasAttachment,
        dmPrefetchedData,
        mentionFacts,
        preview,
      );
      return;
    }

    const workspaceId = await channelRepository.getWorkspaceId(channelId);
    // In thread replies, disable @channel/@here expansion by not passing channelId.
    // mentionFacts is computed above (the note for forwards, the content otherwise)
    const mentionedUsers = await this.resolveMentionedUsers(
      mentionFacts,
      workspaceId,
      allowBroadcastExpansion ? channelId : undefined,
      artifactBroadcastsToChannel,
    );
    const channelParticipantIds = new Set(channelParticipants.map(p => p.userId));

    const validMentionedUsers = mentionRecipients(mentionedUsers, {
      participantIds: channelParticipantIds,
      senderId,
    });

    const mentionedAppUsersIds = validMentionedUsers.filter(u => appUserIds.includes(u.userId)).map(u => u.userId);

    if (mentionedAppUsersIds.length > 0) {
      void this.handlleMessageAppEvents(AppEventType.APP_MENTION, await appMentionPayload({
        messageId,
        conversationId,
        channelId,
        channelName: channel?.name ?? channelId,
        content,
        cleanContent,
        createdAt: message.createdAt,
        hasAttachment: message.hasAttachment,
        senderId,
        senderName,
      }), mentionedAppUsersIds);
    }

    // Notify app users in the channel when any user is mentioned
    const nonAppMentionedUserIds = validMentionedUsers
      .filter(u => !appUserIds.includes(u.userId))
      .map(u => u.userId);
    const observerAppUserIds = appUserIds.filter(id => !mentionedAppUsersIds.includes(id) && id !== senderId);

    const userMentionedPayload: UserMentionedEventPayload = {
      conversationId,
      messageId,
      content: content,
      cleanContent: cleanContent,
      createdAt: message.createdAt,
      userId: senderId,
      senderName,
      channelId,
      channelName: channel?.name ?? channelId,
      mentionedUserIds: nonAppMentionedUserIds,
    };

    // Existing flow (UNCHANGED): deliver to channel-member apps only.
    if (nonAppMentionedUserIds.length > 0 && observerAppUserIds.length > 0) {
      void this.handlleMessageAppEvents(AppEventType.USER_MENTIONED, userMentionedPayload, observerAppUserIds);
    }

    // Additive: also deliver to the Digital Twin at workspace scope so it fires
    // in channels it isn't a member of. De-duped against observerAppUserIds so a
    // twin that IS a channel member isn't notified twice. No other app's
    // delivery changes.
    if (nonAppMentionedUserIds.length > 0) {
      void this.emitUserMentionedToTwin(workspaceId, userMentionedPayload, observerAppUserIds);
    }
    
    const finalMentionedUserIds = validMentionedUsers
      .map(user => user.userId);

    const notificationUserIds = [
      ...new Set(
        mentionedUsers
          .map(u => u.userId)
          .filter(
            userId =>
              channelParticipantIds.has(userId) &&
              userId !== senderId
          )
      ),
    ];
    // Direct/group mentions must not be gated by the @channel/@here toggle, so they
    // are notified separately from users reached only through the broadcast.
    const personallyMentionedIds = new Set(finalMentionedUserIds);
    const directNotificationUserIds = notificationUserIds.filter(id => personallyMentionedIds.has(id));
    const broadcastNotificationUserIds = notificationUserIds.filter(id => !personallyMentionedIds.has(id));

    if (validMentionedUsers.length > 0) {
      const isThreadActivity = conversation.initialMessageId !== messageId;
      await activityService.createActivities(
        mentionActivities(validMentionedUsers, { messageId, channelId, senderId, isThreadActivity }),
      );
    }

    // Uses isReply calculated earlier for thread context in notifications
    const mentionedUserIdSet = new Set(notificationUserIds);

    // Pre-fetch channelUserStatus + userPresence + userPreference once for all
    // channel participants. All notification calls below operate on disjoint subsets
    // of channelParticipants, so this single round-trip replaces N×3 sequential fetches.
    const prefetchedData = channelParticipants.length > 0
      ? await prefetchFilterData(channelParticipants.map(p => p.userId), channelId).catch(e => {
          logger.error('[MessagesSideEffect] Failed to prefetch filter data for channel', { error: e });
          return undefined;
        })
      : undefined;

    // Keyword-notification matching: scan the message's plain text against
    // every participant's configured keywords (already loaded by
    // prefetchFilterData). Mentioned users are excluded so a mention+keyword
    // overlap produces exactly one (mention) notification; the sender, bots,
    // and deactivated users never match. Runs for top-level messages AND
    // thread replies — keyword recipients are notified regardless of thread
    // subscription. DM channels never reach this point (early return above).
    // The content is sealed: the keywords are matched without reading it (matchKeywordsSafe).
    // When that fails no keyword notification is sent for this message.
    let keywordMatchesByUser = new Map<string, string[]>();
    if (prefetchedData) {
      const candidateKeywords = new Map<string, string[]>();
      for (const participant of channelParticipants) {
        const userId = participant.userId;
        if (userId === senderId) continue;
        if (mentionedUserIdSet.has(userId)) continue;
        if (appUserIds.includes(userId)) continue;
        if (inactiveUserIds.has(userId)) continue;
        const keywords = prefetchedData.preferences.get(userId)?.notificationKeywords;
        if (keywords?.length) candidateKeywords.set(userId, keywords);
      }
      try {
        keywordMatchesByUser = await matchKeywordsSafe(content, candidateKeywords, { workspaceId: this.ctx.workspaceId });
      } catch (error) {
        logger.error('[SIDE-EFFECT] Keyword matching failed', { error });
      }
    }
    const keywordUserIds = [...keywordMatchesByUser.keys()];
    const keywordUserIdSet = new Set(keywordUserIds);

    if (!isReply) {
      const channelMessageRecipientIds = channelParticipants
        .map(participant => participant.userId)
        // Keyword-matched users get the stronger mention-style notification
        // instead of the channel-message one.
        .filter(userId => userId !== senderId && !mentionedUserIdSet.has(userId) && !keywordUserIdSet.has(userId));

      if (channelMessageRecipientIds.length > 0) {
        try {
          await notificationService.createChannelMessageNotifications(
            channelMessageRecipientIds,
            messageId,
            conversationId,
            channelId,
            channelName,
            senderId,
            senderName,
            cleanContent,
            this.ctx.workspaceId,
            sender?.picture ?? '',
            prefetchedData,
            preview,
          );
        } catch (error) {
          logger.error('[SIDE-EFFECT] Spaces channel message notifications failed', { error });
        }
      }
    }

    // Track mention-delivered IDs to exclude from thread reply notifications.
    let deliveredMentionUserIds: string[] = [];

    if (notificationUserIds.length > 0) {
      await handleUnreadCount(
        channelId,
        isDMChannel,
        channelParticipants,
        senderId
      );
      const notifyMentionGroup = (userIds: string[], groupMentionType: typeof mentionType) =>
        userIds.length === 0
          ? Promise.resolve<string[]>([])
          : notifyMentioned(userIds, {
              workspaceId: this.ctx.workspaceId,
              messageId,
              conversationId,
              channelId,
              channelName,
              senderId,
              senderName,
              senderPicture: sender?.picture ?? '',
              cleanContent,
              preview,
              isReply: !!isReply,
              isDM: isOneToOneDM,
              mentionType: groupMentionType,
              prefetchedData,
              slackEmails: new Map(
                userIds
                  .map(id => channelParticipants.find(p => p.userId === id))
                  .filter(p => p?.user?.email)
                  .map(p => [p!.userId, p!.user.email]),
              ),
            });
      const [directDelivered, broadcastDelivered] = await Promise.all([
        notifyMentionGroup(directNotificationUserIds, undefined),
        notifyMentionGroup(broadcastNotificationUserIds, mentionType),
      ]);
      deliveredMentionUserIds = [...directDelivered, ...broadcastDelivered];
    }

    // Keyword-match notifications: delivered like a mention (activity feed +
    // push + Slack) for users whose configured keywords appear in the message.
    let deliveredKeywordUserIds: string[] = [];
    if (keywordUserIds.length > 0) {
      const isThreadActivity = conversation.initialMessageId !== messageId;

      await activityService.createActivities(keywordUserIds.map(userId => ({
        id: uuidv4(),
        userId,
        actorId: senderId,
        actorAction: 'keyword_match' as const,
        actionSource: 'message' as const,
        actionSourceId: messageId,
        messageId: messageId,
        channelId,
        isThreadActivity,
        classification: ActivityClassification.PENDING,
      })));

      const keywordEmailMap = new Map(
        keywordUserIds
          .map(id => userMap.get(id))
          .filter(u => u?.email)
          .map(u => [u!.id, u!.email])
      );

      let keywordSlackEmails = Array.from(keywordEmailMap.values());
      try {
        const { deliveredUserIds } = await notificationService.createKeywordNotifications(
          keywordUserIds,
          messageId,
          conversationId,
          channelId,
          channelName,
          senderId,
          senderName,
          cleanContent,
          this.ctx.workspaceId,
          keywordMatchesByUser,
          !!isReply,
          sender?.picture ?? '',
          prefetchedData,
          preview,
        );

        deliveredKeywordUserIds = deliveredUserIds;
        keywordSlackEmails = getSlackRecipientEmails(keywordSlackEmails, deliveredUserIds, keywordEmailMap);
      } catch (error) {
        logger.error('[SIDE-EFFECT] Keyword-match notifications failed — sending Slack to all recipients', { error });
      }

      await slackService.sendMentionNotifications(
        keywordSlackEmails,
        senderName,
        channelName,
        channelId,
        conversationId,
        messageId,
        undefined
      );
    }

    await this.handleSpecialMentionActivities(
      channelId,
      messageId,
      senderId,
      mentionType,
      finalMentionedUserIds,
      conversation.initialMessageId !== messageId,
      // Artifacts render their own activity card, so they claim a distinct
      // action and skip audience classification — the audience is the command's
      // by definition, not something to infer.
      artifactBroadcastsToChannel
        ? { actorAction: 'slash_command_artifact', classification: ActivityClassification.FYI }
        : undefined,
    );

    // Handle bot mentions in channels - trigger bot execution when @mentioned
    await this.handleBotMentions(
      message,
      contentFacts?.userIds ?? [],
      conversation,
      channel,
      sender,
      channelParticipants
    );

    if (isReply && conversationId) {
      // Exclude already-notified mention recipients from thread replies.
      const replyExcludedUserIds = [
        ...new Set([
          ...finalMentionedUserIds,
          ...deliveredMentionUserIds,
          ...keywordUserIds,
          ...deliveredKeywordUserIds,
        ]),
      ];
      await this.createReplyActivity(
        conversationId,
        messageId,
        notificationUserIds,
        senderId,
        channelId,
        channelName,
        senderName,
        cleanContent,
        channelParticipants,
        sender?.picture ?? '',
        isOneToOneDM,
        prefetchedData,
        false,
        replyExcludedUserIds,
        this.ctx.workspaceId,
        preview,
      );
    }

    // Queue Vespa indexing for message attachments
    await this.queueVespaIndexingForAttachments(messageId);

    // Disabled (LLM)
    // if (message.msgType === 'USER') {
    //   this.keepThreadSummaryWarm(conversationId, channelId).catch(error => {
    //     logger.error('[MessagesSideEffect] Failed to keep thread summary warm:', {
    //       conversationId,
    //       error: error instanceof Error ? error.message : String(error),
    //     });
    //   });
    // }
  }

  // Disabled (LLM)
  // private async keepThreadSummaryWarm(conversationId: string, channelId: string): Promise<void> {
  //   if (!isThreadSummaryEnabledForChannel(channelId)) return;
  //   if (!(await hasPendingRecommendations(conversationId))) return;

  //   await getOrGenerateThreadSummary(conversationId);
  // }

  /**
   * Resolve link preview for a message: tries internal app link first,
   * falls back to external OG metadata.
   */
  /**
   * Parse any Bitbucket URL and extract relevant information.
   * Supports: PRs, commits, files, repos, branches, and generic Bitbucket links.
   * 
   * Examples:
   * - PR: https://bitbucket.example.com/projects/XYNE/repos/xyne-spaces/pull-requests/2
   * - Commit: https://bitbucket.example.com/projects/XYNE/repos/xyne-spaces/commits/abc123
   * - File: https://bitbucket.example.com/projects/XYNE/repos/xyne-spaces/browse/src/file.ts
   * - Repo: https://bitbucket.example.com/projects/XYNE/repos/xyne-spaces
   */
  private parseBitbucketUrl(url: string): {
    type: 'pr' | 'commit' | 'file' | 'repo' | 'branch' | 'generic';
    project?: string;
    repo?: string;
    prNumber?: number;
    commitHash?: string;
    filePath?: string;
    hostname: string;
    pathname: string;
  } | null {
    try {
      const urlObj = new URL(url);
      
      // Extract Bitbucket domain from config (BITBUCKET_BASE_URL); none → not ours
      if (!config.bitbucket.baseUrl) {
        return null;
      }
      const bitbucketDomain = new URL(config.bitbucket.baseUrl).hostname;
      
      // Only handle configured Bitbucket domain
      if (!urlObj.hostname.includes(bitbucketDomain)) {
        return null;
      }

      const pathname = urlObj.pathname;
      
      // Try PR pattern: /projects/{PROJECT}/repos/{REPO}/pull-requests/{NUMBER}
      const prMatch = pathname.match(/\/projects\/([^/]+)\/repos\/([^/]+)\/pull-requests\/(\d+)/);
      if (prMatch) {
        return {
          type: 'pr',
          project: prMatch[1],
          repo: prMatch[2],
          prNumber: parseInt(prMatch[3], 10),
          hostname: urlObj.hostname,
          pathname,
        };
      }
      
      // Try commit pattern: /projects/{PROJECT}/repos/{REPO}/commits/{HASH}
      const commitMatch = pathname.match(/\/projects\/([^/]+)\/repos\/([^/]+)\/commits\/([a-f0-9]+)/);
      if (commitMatch) {
        return {
          type: 'commit',
          project: commitMatch[1],
          repo: commitMatch[2],
          commitHash: commitMatch[3],
          hostname: urlObj.hostname,
          pathname,
        };
      }
      
      // Try file/browse pattern: /projects/{PROJECT}/repos/{REPO}/browse/{PATH}
      const fileMatch = pathname.match(/\/projects\/([^/]+)\/repos\/([^/]+)\/browse\/(.+)/);
      if (fileMatch) {
        return {
          type: 'file',
          project: fileMatch[1],
          repo: fileMatch[2],
          filePath: fileMatch[3],
          hostname: urlObj.hostname,
          pathname,
        };
      }
      
      // Try branch pattern: /projects/{PROJECT}/repos/{REPO}/branches
      const branchMatch = pathname.match(/\/projects\/([^/]+)\/repos\/([^/]+)\/branches/);
      if (branchMatch) {
        return {
          type: 'branch',
          project: branchMatch[1],
          repo: branchMatch[2],
          hostname: urlObj.hostname,
          pathname,
        };
      }
      
      // Try repo home pattern: /projects/{PROJECT}/repos/{REPO}
      const repoMatch = pathname.match(/\/projects\/([^/]+)\/repos\/([^/]+)\/?$/);
      if (repoMatch) {
        return {
          type: 'repo',
          project: repoMatch[1],
          repo: repoMatch[2],
          hostname: urlObj.hostname,
          pathname,
        };
      }
      
      // Generic Bitbucket link (project pages, settings, etc.)
      return {
        type: 'generic',
        hostname: urlObj.hostname,
        pathname,
      };
      
    } catch {
      return null;
    }
  }

  /**
   * Extract metadata from Bitbucket API response based on URL type.
   */
  /**
   * Create URL-derived Bitbucket metadata for all link types.
   */
  private createUrlDerivedBitbucketMetadata(
    parsedUrl: ReturnType<typeof this.parseBitbucketUrl>,
    url: string,
  ): LinkPreviewData {
    if (!parsedUrl) {
      return {
        url,
        title: 'Bitbucket',
        description: '',
        siteName: 'Bitbucket',
        favicon: 'https://bitbucket.example.com/favicon.ico',
      };
    }

    let title: string;
    let description: string;
    
    switch (parsedUrl.type) {
      case 'pr':
        title = `Pull Request #${parsedUrl.prNumber}`;
        description = `${parsedUrl.project}/${parsedUrl.repo}`;
        break;
      
      case 'commit':
        title = `Commit ${parsedUrl.commitHash?.slice(0, 7)}`;
        description = `${parsedUrl.project}/${parsedUrl.repo}`;
        break;
      
      case 'file':
        title = parsedUrl.filePath || 'File';
        description = `${parsedUrl.project}/${parsedUrl.repo}`;
        break;
      
      case 'repo':
        title = parsedUrl.repo || 'Repository';
        description = `Project: ${parsedUrl.project}`;
        break;
      
      case 'branch':
        title = 'Branches';
        description = `${parsedUrl.project}/${parsedUrl.repo}`;
        break;
      
      case 'generic':
        title = parsedUrl.pathname.split('/').filter(Boolean).pop() || 'Bitbucket';
        description = 'Bitbucket';
        break;
      
      default:
        title = 'Bitbucket';
        description = '';
    }
    
    return {
      url,
      title,
      description,
      siteName: 'Bitbucket',
      favicon: `https://${parsedUrl.hostname}/favicon.ico`,
    };
  }

  /**
   * Resolve Bitbucket link preview using URL-derived metadata.
   * Supports all Bitbucket link types: PRs, commits, files, repos, branches, and generic links.
   * Extracts context from URL structure to generate preview (title, description, etc.)
   * Returns true if preview was written, false otherwise.
   */
  private async resolveBitbucketLinkPreview(
    messageId: string,
    conversationId: string,
    url: string,
  ): Promise<boolean> {
    const parsedUrl = this.parseBitbucketUrl(url);
    if (!parsedUrl) return false;

    logger.info('[MessagesSideEffect] Detected Bitbucket URL:', {
      url,
      type: parsedUrl.type,
      project: parsedUrl.project,
      repo: parsedUrl.repo,
    });

    // Generate URL-derived metadata
    const metadata = this.createUrlDerivedBitbucketMetadata(parsedUrl, url);

    // Write preview to database
    const md = serializeLinkPreviewMd(metadata);
    if (!md) return false;

    // The message may have been posted by a bot rather than the ambient user,
    // so the write runs above the caller's own scope.
    await writeMessageLinkPreview(messageId, md);

    await this.syncConversationMessageMetadata(conversationId);

    logger.info(`[MessagesSideEffect] Updated message ${messageId} with Bitbucket ${parsedUrl.type} preview`);
    return true;
  }

  private async resolveLinkPreview(
    messageId: string,
    conversationId: string,
    content: string,
  ): Promise<void> {
    const contentWithoutMentions = content.replace(
      /<span[^>]*class="[^"]*chat-input-mention[^"]*"[^>]*>@[^<]+<\/span>/g,
      ''
    );

    // 1) Try internal app link first (DB lookup, no HTTP fetch)
    const resolvedInternal = await this.resolveInternalLinkPreview(
      messageId,
      conversationId,
      contentWithoutMentions,
    );
    if (resolvedInternal) return;

    // 2) Try Xyne call link preview (DB lookup, no HTTP fetch)
    const resolvedCall = await this.resolveCallLinkPreview(
      messageId,
      conversationId,
      contentWithoutMentions,
    );
    if (resolvedCall) return;

    // 3) Try Bitbucket PR link preview (API-first with URL-derived fallback)
    const url = extractFirstUrl(contentWithoutMentions);
    if (url) {
      const resolvedBitbucket = await this.resolveBitbucketLinkPreview(
        messageId,
        conversationId,
        url,
      );
      if (resolvedBitbucket) return;
    }

    // 4) Fall through to external OG-based preview
    await this.resolveExternalLinkPreview(messageId, conversationId, contentWithoutMentions);
  }

  /**
   * Detect a Xyne call link and write a pointer block (url + externalId) — no HTTP fetch. The
   * card reads title and status live (see CallLinkPreview); this only checks the call exists.
   *
   * Returns true even when the call is unresolved: falling through hands the link to the OG
   * scraper, which fetches our own SPA and produces a generic "Xyne Spaces" card.
   */
  private async resolveCallLinkPreview(
    messageId: string,
    conversationId: string,
    content: string,
  ): Promise<boolean> {
    const callLink = extractCallLink(content);
    if (!callLink) return false;

    logger.info('[MessagesSideEffect] Detected Xyne call URL:', {
      url: callLink.url,
      externalId: callLink.externalId,
    });

    const call = await findCallForLinkPreview(callLink.externalId);

    if (!call) {
      logger.info(
        `[MessagesSideEffect] No call for externalId ${callLink.externalId}; skipping preview`,
      );
      return true;
    }

    // Recordings share this table: a HEADLESS row gets no card, but is still claimed.
    if (call.callType === CallType.HEADLESS) return true;

    const md = serializeCallPreviewMd({ url: callLink.url, externalId: call.externalId });
    if (!md) return true;

    // The message may be a bot's, so the write runs above the caller's own scope.
    await writeMessageLinkPreview(messageId, md);

    await this.syncConversationMessageMetadata(conversationId);

    logger.info(`[MessagesSideEffect] Updated message ${messageId} with call preview`);
    return true;
  }

  /**
   * Fetch external OG metadata for the first URL in the content,
   * then write the result to message.link_preview_md.
   */
  private async resolveExternalLinkPreview(
    messageId: string,
    conversationId: string,
    content: string,
  ): Promise<void> {
    const url = extractFirstUrl(content);
    if (!url) return;

    logger.info('[MessagesSideEffect] Detected external URL:', url);

    // Composed from the page fetched through the egress gateway: stored sealed as it is.
    const md = await linkPreviewService.previewMd(url, this.ctx.workspaceId);
    if (!md) return;

    await writeMessageLinkPreview(messageId, md);

    await this.syncConversationMessageMetadata(conversationId);

    logger.info(`[MessagesSideEffect] Updated message ${messageId} with external link preview`);
  }

  /**
   * Detect an internal app URL in content and resolve it via DB lookups.
   * Returns true if an internal preview was written, false otherwise.
   */
  private async resolveInternalLinkPreview(
    messageId: string,
    sourceConversationId: string,
    content: string,
  ): Promise<boolean> {
    const rawUrl = extractInternalUrl(content);
    if (!rawUrl) return false;

    const info = parseInternalUrl(rawUrl);
    if (!info) return false;

    logger.info('[MessagesSideEffect] Detected internal URL:', rawUrl);

    let targetMessageId: string | undefined = info.messageId;
    let targetConversationId = info.conversationId;

    if (!targetConversationId && info.ticketId) {
      const ticket = await db.ticket.findUnique({
        where: { id: info.ticketId },
        select: { conversationId: true },
      });
      targetConversationId = ticket?.conversationId ?? undefined;
    }

    if (!targetMessageId && targetConversationId) {
      const conv = await db.conversation.findUnique({
        where: { conversationId: targetConversationId },
        select: { initialMessageId: true },
      });
      targetMessageId = conv?.initialMessageId ?? undefined;
    }

    if (!targetMessageId) return false;

    const targetMessage = await db.message.findUnique({
      where: { messageId: targetMessageId },
    });
    if (!targetMessage) return false;

    const [senderUser, conv, messageAttachments] = await Promise.all([
      db.user.findUnique({
        where: { id: targetMessage.senderId },
        select: { id: true, name: true, displayName: true, picture: true },
      }),
      db.conversation.findUnique({
        where: { conversationId: targetMessage.conversationId },
        select: { conversationId: true, replyCount: true, channelId: true },
      }),
      db.messageAttachment.findMany({
        where: {
          entityId: targetMessageId,
          entityType: AttachmentEntityType.CHAT,
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    if (!senderUser || !conv) return false;

    const channel = await db.channel.findUnique({
      where: { id: conv.channelId },
      select: { id: true, name: true, scopeType: true },
    });
    if (!channel) return false;

    // The linked message's content, its link preview, its attachments' names and its ticket's
    // title and description are sealed: the preview is composed (messagePreviewMd) from them, with every
    // other field plain. Long content (over 300 visible characters) is cut to 600, as before.
    const targetFacts = await readRowFacts(
      'Message',
      targetMessage,
      { content: { textLength: derive.textLength } },
      this.ctx.workspaceId,
    );
    const contentMaxLength = (targetFacts.content?.textLength ?? 0) > 300 ? 600 : undefined;

    // Nested link preview: link_preview_md (new, sealed: composed in) or metadata.linkPreview (legacy)
    let legacyNestedLinkPreview: Record<string, unknown> | undefined;
    if (!targetMessage.link_preview_md) {
      const msgMeta = targetMessage.metadata as Record<string, unknown> | null;
      legacyNestedLinkPreview = msgMeta?.['linkPreview'] as Record<string, unknown> | undefined;
    }

    // Skip ticket attach for message-level links so a copied reply doesn't render as the ticket card.
    const ticket = info.type === 'message'
      ? null
      : await db.ticket.findFirst({
          where: { conversationId: targetMessage.conversationId },
        });

    // Attachments without their (sealed) names: the template puts them back, in this order.
    const attachments = messageAttachments.map((att) => ({
      id: att.id,
      entityType: att.entityType,
      entityId: att.entityId,
      storageProvider: att.storageProvider,
      mimetype: att.mimetype,
      size: att.size,
      width: att.width ?? null,
      height: att.height ?? null,
      uploadedByUserId: att.uploadedByUserId,
      createdAt: att.createdAt.getTime(),
      url: att.url,
      createdBy: att.createdBy,
      metadata: (att.metadata as Record<string, unknown>) ?? null,
      conversationId: att.conversationId ?? null,
      thumbnailUrl: att.thumbnailUrl ?? null,
    }));

    const previewData: Omit<MessagePreviewData, 'content' | 'attachments' | 'ticket'> & {
      attachments?: typeof attachments;
      ticket?: Omit<TicketPreviewSnapshot, 'title' | 'description'>;
    } = {
      url: rawUrl,
      messageId: targetMessage.messageId,
      channelId: channel.id,
      channelName: channel.name,
      channelScopeType: channel.scopeType,
      senderId: senderUser.id,
      senderName: senderUser.displayName || senderUser.name,
      senderAvatar: senderUser.picture ?? undefined,
      timestamp: targetMessage.createdAt.toISOString(),
      replyCount: conv.replyCount,
      isDeleted: targetMessage.isDeleted,
      hasAttachment: attachments.length > 0,
      attachments: attachments.length > 0 ? attachments : undefined,
      nestedLinkPreview: legacyNestedLinkPreview ?? undefined,
      ticket: ticket ? {
        id: ticket.id,
        statusV2: ticket.statusV2,
        priority: ticket.priority,
        xyneId: ticket.xyneId,
        createdBy: ticket.createdBy,
        assignedTo: ticket.assignedTo,
        eta: ticket.eta?.toISOString() ?? null,
        conversationId: ticket.conversationId,
        channelId: ticket.channelId,
        stageName: ticket.stageName,
        projectId: ticket.projectId,
        boardId: ticket.boardId,
        createdAt: ticket.createdAt.toISOString(),
        updatedAt: ticket.updatedAt.toISOString(),
      } : undefined,
    };

    const composed = await composeSafe(
      {
        template: messagePreviewMdTemplate,
        inputs: {
          // Plain JSON fields only (undefined dropped, as the md serializer drops them).
          preview: JSON.parse(JSON.stringify(previewData)) as Record<string, unknown>,
          content: targetMessage.content,
          ...(contentMaxLength ? { contentMaxLength } : {}),
          attachmentNames: messageAttachments.map((att) => att.originalFilename),
          ticketTitle: ticket?.title ?? null,
          ticketDescription: ticket?.description ?? null,
          nestedLinkPreviewMd: targetMessage.link_preview_md ?? null,
        },
      },
      { workspaceId: this.ctx.workspaceId },
    );
    if (composed.unchanged) return false;
    const md = composed.value;

    await writeMessageLinkPreview(messageId, md);

    await this.syncConversationMessageMetadata(sourceConversationId);

    logger.info(`[MessagesSideEffect] Updated message ${messageId} with internal link preview`);
    return true;
  }

  /**
   * Keep denormalized conversation message metadata in sync after direct Prisma updates
   * to a message row, such as link_preview_md side-effect writes.
   */
  private async syncConversationMessageMetadata(conversationId?: string): Promise<void> {
    if (!conversationId) {
      return;
    }

    await messageMetadataService.syncInitialMessageMd(conversationId);
  }

  /** Tells the one person a message is visible to about it, as a reply in its thread. */
  private async notifyViewer(
    message: { messageId: string; senderId: string; content: UnreadableString; conversationId: string; msgType: string; hasAttachment: boolean },
    viewerId: string,
  ): Promise<void> {
    const { messageId, senderId, content, conversationId, msgType, hasAttachment } = message;
    if (viewerId === senderId) return;
    const conversation = await db.conversation.findUnique({
      where: { conversationId },
      select: { channelId: true, channel: { select: { name: true, scopeType: true } } },
    });
    if (!conversation?.channelId) return;
    const { channelId, channel } = conversation;
    const isGroupDm = channel?.scopeType === ChannelScopeType.GROUP_DM;
    const isDm = channel?.scopeType === ChannelScopeType.DM;
    const [sender, viewer, preview, members] = await Promise.all([
      db.user.findUnique({ where: { id: senderId }, select: { name: true, displayName: true, picture: true } }),
      db.user.findUnique({ where: { id: viewerId }, select: { email: true } }),
      composeNotificationPreview({ content, msgType, hasAttachment }, this.ctx.workspaceId),
      isDm || isGroupDm ? db.channelParticipant.findMany({ where: { channelId }, select: { userId: true } }) : [],
    ]);
    // A DM's own name is its member ids.
    const memberIds = members.map(m => m.userId).filter(id => isGroupDm || id !== senderId);
    const memberUsers = memberIds.length > 0
      ? await db.user.findMany({ where: { id: { in: memberIds } }, select: { name: true } })
      : [];
    const channelName = isDm || isGroupDm
      ? formatDmChannelName(memberUsers.map(u => u.name || 'Unknown'))
      : channel?.name || 'Unknown Channel';
    const senderName = sender?.displayName || sender?.name || 'Someone';
    await activityService.upsertReplyActivityV2({
      conversationId,
      parentMessageId: conversationId,
      channelId,
      actorId: senderId,
      recipientUserId: viewerId,
      latestReplyMessageId: messageId,
      workspaceId: this.ctx.workspaceId,
    });
    const delivered = await notificationService.createThreadReplyNotifications(
      [viewerId],
      messageId,
      conversationId,
      channelId,
      channelName,
      senderId,
      senderName,
      getNotificationPreviewContent(content, msgType, hasAttachment),
      this.ctx.workspaceId,
      isDm,
      sender?.picture ?? '',
      undefined,
      isGroupDm,
      preview,
    ).then(r => r.deliveredUserIds.includes(viewerId), error => {
      logger.error('[MessagesSideEffect] Notification for a one-person message failed; sending Slack', { messageId, error });
      return false;
    });
    if (viewer?.email && !delivered) {
      await slackService.sendThreadReplyNotifications([viewer.email], senderName, channelName, channelId, conversationId, messageId);
    }
  }

  private async createReplyActivity(
    conversationId: string,
    replyMessageId: string,
    mentionedUserIds: string[],
    senderUserId: string,
    channelId: string,
    channelName: string,
    senderName: string,
    cleanContent: string,
    channelParticipants: Array<{ userId: string; user: { email: string; name: string } }>,
    senderPicture: string = '',
    isDMChannel: boolean = false,
    prefetchedData?: PrefetchedFilterData,
    isGroupDM: boolean = false,
    excludedUserIds: string[] = [],
    workspaceId?: string,
    preview?: UnreadableString,
  ): Promise<void> {
    const channelParticipantIds = new Set(channelParticipants.map(p => p.userId));
    const participants = await db.conversationParticipant.findMany({
      where: {
        conversationId,
        isSubscribed: true,
      },
      select: { userId: true }
    });

    const participantIds = participants
      .map(p => p.userId)
      .filter(userId => userId !== senderUserId)
      .filter(userId => !mentionedUserIds.includes(userId))
      .filter(userId => !excludedUserIds.includes(userId));

    const validParticipantIds = participantIds.filter(userId =>
      channelParticipantIds.has(userId)
    );

    if (validParticipantIds.length === 0) return;

    await Promise.all(
      validParticipantIds.map(userId =>
        activityService.upsertReplyActivityV2({
          conversationId,
          parentMessageId: conversationId,
          channelId,
          actorId: senderUserId,
          recipientUserId: userId,
          latestReplyMessageId: replyMessageId,
          workspaceId,
        })
      )
    );

    const userEmailMap = new Map(
      channelParticipants
        .filter(p => validParticipantIds.includes(p.userId) && p.user?.email)
        .map(p => [p.userId, p.user.email])
    );
    const replyEmails = Array.from(userEmailMap.values());

    let slackRecipientEmails = replyEmails;
    try {
      const { deliveredUserIds } = await notificationService.createThreadReplyNotifications(
        validParticipantIds,
        replyMessageId,
        conversationId,
        channelId,
        channelName,
        senderUserId,
        senderName,
        cleanContent,
        this.ctx.workspaceId,
        isDMChannel,
        senderPicture,
        prefetchedData,
        isGroupDM,
        preview,
      );

      slackRecipientEmails = getSlackRecipientEmails(replyEmails, deliveredUserIds, userEmailMap);
    } catch (error) {
      logger.error('[SIDE-EFFECT] Spaces thread reply notifications failed — sending Slack to all recipients', { error });
    }

    await slackService.sendThreadReplyNotifications(
      slackRecipientEmails,
      senderName,
      channelName,
      channelId,
      conversationId,
      replyMessageId
    );
  }

  private async handleDMChannelMessage(
    messageId: string,
    conversationId: string,
    channelId: string,
    senderId: string,
    appUserIds: string[],
    channelName: string,
    senderName: string,
    senderPicture: string,
    cleanContent: string,
    htmlContent: UnreadableString,
    initialMessageId: string | null,
    channelParticipants: Array<{ userId: string; user: { email: string; name: string } }>,
    mentionType: '@channel' | '@here' | undefined,
    createdAt: Date,
    scopeType: ChannelScopeType,
    hasAttachment: boolean,
    prefetchedData: PrefetchedFilterData | undefined,
    mentionFacts: MentionFacts,
    preview: UnreadableString | undefined,
  ): Promise<void> {
    const isReply = !!(initialMessageId && initialMessageId !== messageId);
    if (mentionType) {
      await this.handleSpecialMentionActivities(channelId, messageId, senderId, mentionType, [], initialMessageId !== messageId);
    }

    if (scopeType === 'DM' && !appUserIds.includes(senderId)) {
      const attachments = hasAttachment
        ? await messageAttachmentRepository.findByMessageId(messageId)
        : [];

      void this.handlleMessageAppEvents(AppEventType.DM, {
        conversationId,
        messageId,
        content: htmlContent,
        cleanContent: cleanContent,
        createdAt,
        userId: senderId,
        channelId,
        ...(attachments.length > 0 && {
          attachments: attachments.map(att => ({
            attachmentId: att.id,
            fileName: att.originalFilename,
            fileSize: att.size,
            mimeType: att.mimetype,
            fileUrl: att.url,
          })),
        }),
      }, appUserIds);

    }

    if (isReply && conversationId) {
      let groupDMThreadMentionedUserIds: string[] = [];
      if (scopeType === ChannelScopeType.GROUP_DM) {
        const recipientIds = channelParticipants
          .map(p => p.userId)
          .filter(id => id !== senderId);

        if (mentionType) {
          // @channel/@here in GROUP_DM thread: use 'thread_mention' context.
          // Personally mentioned members are sent without mentionType so the
          // @channel/@here toggle can't suppress their mention.
          const personalIds = await this.getPersonalGroupDMMentionIds(mentionFacts, channelParticipants, senderId);
          const personalSet = new Set(personalIds);
          const sendThreadMentions = async (userIds: string[], groupMentionType: '@channel' | '@here' | undefined) => {
            if (userIds.length === 0) return [];
            try {
              const { deliveredUserIds } = await notificationService.createMentionNotifications(
                userIds,
                messageId,
                conversationId,
                channelId,
                channelName,
                senderId,
                senderName,
                cleanContent,
                this.ctx.workspaceId,
                groupMentionType,
                false,
                true,
                senderPicture,
                prefetchedData,
                true, // isGroupDM
                preview,
              );
              return deliveredUserIds;
            } catch (error) {
              logger.error('[SIDE-EFFECT] GROUP_DM thread @channel/@here notifications failed', { error });
              return [];
            }
          };
          const [personalDelivered, broadcastDelivered] = await Promise.all([
            sendThreadMentions(personalIds, undefined),
            sendThreadMentions(recipientIds.filter(id => !personalSet.has(id)), mentionType),
          ]);
          groupDMThreadMentionedUserIds = [...personalDelivered, ...broadcastDelivered];
        } else {
          // @username mentions in GROUP_DM thread.
          const participantSet = new Set(channelParticipants.map(p => p.userId));
          const mentioned = await this.resolveMentionedUsers(
            mentionFacts,
            this.ctx.workspaceId,
            channelId,
            undefined,
          );
          const groupDMThreadMentionedUsers = mentioned
            .filter(u => (u.mentionSource === 'direct' || u.mentionSource === 'group')
              && participantSet.has(u.userId) && u.userId !== senderId)
            .map(u => ({ userId: u.userId, mentionSource: u.mentionSource as 'direct' | 'group' }));
          groupDMThreadMentionedUserIds = groupDMThreadMentionedUsers.map(u => u.userId);

          // Digital Twin: deliver USER_MENTIONED for group-DM thread @mentions.
          // Installed-app APP_MENTION delivery for group DMs is handled just
          // below (XYNE-17556); the twin is a separate workspace-scoped observer.
          void this.emitUserMentionedToTwin(this.ctx.workspaceId, {
            conversationId,
            messageId,
            content: htmlContent,
            cleanContent,
            createdAt,
            userId: senderId,
            senderName,
            channelId,
            channelName,
            mentionedUserIds: groupDMThreadMentionedUserIds,
          });

          // XYNE-17556: deliver APP_MENTION to @mentioned installed apps that are
          // members of this group DM. Mirrors the channel path. The sender is
          // excluded here (and again in handleEventSubscriptionsForUsers) so an
          // app can never re-trigger itself in a small group DM.
          const threadMentionedAppUserIds = groupDMThreadMentionedUserIds
            .filter(id => appUserIds.includes(id) && id !== senderId);
          if (threadMentionedAppUserIds.length > 0) {
            const appMentionAttachments = hasAttachment
              ? await messageAttachmentRepository.findByMessageId(messageId)
              : [];
            void this.handlleMessageAppEvents(AppEventType.APP_MENTION, {
              conversationId,
              messageId,
              content: htmlContent,
              cleanContent,
              createdAt,
              userId: senderId,
              senderName,
              channelId,
              channelName,
              ...(appMentionAttachments.length > 0 && {
                attachments: appMentionAttachments.map(att => ({
                  attachmentId: att.id,
                  fileName: att.originalFilename,
                  fileSize: att.size,
                  mimeType: att.mimetype,
                  fileUrl: att.url,
                })),
              }),
            }, threadMentionedAppUserIds);
          }

          if (groupDMThreadMentionedUserIds.length > 0) {
            try {
              await notificationService.createMentionNotifications(
                groupDMThreadMentionedUserIds,
                messageId,
                conversationId,
                channelId,
                channelName,
                senderId,
                senderName,
                cleanContent,
                this.ctx.workspaceId,
                undefined,
                false,
                true,
                senderPicture,
                prefetchedData,
                true, // isGroupDM
                preview,
              );
            } catch (error) {
              logger.error('[SIDE-EFFECT] GROUP_DM thread mention notifications failed', { error });
            }

            // Activity records for @mentioned users in GROUP_DM thread replies.
            const mentionActivities = groupDMThreadMentionedUsers.map(u => ({
              id: uuidv4(),
              userId: u.userId,
              actorId: senderId,
              actorAction: u.mentionSource === 'direct' ? 'mentioned_user' : 'group_mention',
              actionSource: 'message' as const,
              actionSourceId: messageId,
              messageId,
              channelId,
              isThreadActivity: true,
              classification: ActivityClassification.PENDING,
            }));
            await activityService.createActivities(mentionActivities);
          }
        }
      }

      await this.createReplyActivity(
        conversationId,
        messageId,
        groupDMThreadMentionedUserIds,
        senderId,
        channelId,
        channelName,
        senderName,
        cleanContent,
        channelParticipants,
        senderPicture,
        scopeType === ChannelScopeType.DM,
        prefetchedData,
        scopeType === ChannelScopeType.GROUP_DM,
        [],
        this.ctx.workspaceId,
        preview,
      );
    } else {
      const recipientIds = channelParticipants
        .map(p => p.userId)
        .filter(userId => userId !== senderId);

      const userEmailMap = new Map(
        channelParticipants
          .filter(p => p.user?.email)
          .map(p => [p.userId, p.user.email])
      );
      const recipientEmails = channelParticipants
        .filter(p => p.userId !== senderId && p.user?.email)
        .map(p => p.user.email);

      let allDeliveredUserIds: string[] = [];
      let slackRecipientEmails = recipientEmails;

      if (scopeType === ChannelScopeType.GROUP_DM && mentionType) {
        // Case 1: GROUP_DM @channel/@here — route through createMentionNotifications.
        // Personally mentioned members are sent without mentionType so the
        // @channel/@here toggle can't suppress their mention.
        const personalIds = await this.getPersonalGroupDMMentionIds(mentionFacts, channelParticipants, senderId);
        const personalSet = new Set(personalIds);
        const sendMentions = async (userIds: string[], groupMentionType: '@channel' | '@here' | undefined) => {
          if (userIds.length === 0) return [];
          try {
            const { deliveredUserIds } = await notificationService.createMentionNotifications(
              userIds,
              messageId,
              conversationId,
              channelId,
              channelName,
              senderId,
              senderName,
              cleanContent,
              this.ctx.workspaceId,
              groupMentionType,
              false,
              false,
              senderPicture,
              prefetchedData,
              true, // isGroupDM
              preview,
            );
            return deliveredUserIds;
          } catch (error) {
            logger.error('[SIDE-EFFECT] GROUP_DM @channel/@here mention notifications failed', { error });
            return [];
          }
        };
        const [personalDelivered, broadcastDelivered] = await Promise.all([
          sendMentions(personalIds, undefined),
          sendMentions(recipientIds.filter(id => !personalSet.has(id)), mentionType),
        ]);
        allDeliveredUserIds = [...personalDelivered, ...broadcastDelivered];
        } else {
        // Case 2: GROUP_DM @username mentions + regular DM notifications.
        let groupDMMentionedUserIds: string[] = [];
        let groupDMMentionedUsers: Array<{ userId: string; mentionSource: 'direct' | 'group' }> = [];
        if (scopeType === ChannelScopeType.GROUP_DM) {
          const participantSet = new Set(channelParticipants.map(p => p.userId));
          const mentioned = await this.resolveMentionedUsers(
            mentionFacts,
            this.ctx.workspaceId,
            channelId,
            undefined,
          );
          groupDMMentionedUsers = mentioned
            .filter(u => (u.mentionSource === 'direct' || u.mentionSource === 'group')
              && participantSet.has(u.userId) && u.userId !== senderId)
            .map(u => ({ userId: u.userId, mentionSource: u.mentionSource as 'direct' | 'group' }));
          groupDMMentionedUserIds = groupDMMentionedUsers.map(u => u.userId);

          // Digital Twin: deliver USER_MENTIONED for group-DM @mentions.
          // Installed-app APP_MENTION delivery for group DMs is handled just
          // below (XYNE-17556); the twin is a separate workspace-scoped observer.
          void this.emitUserMentionedToTwin(this.ctx.workspaceId, {
            conversationId,
            messageId,
            content: htmlContent,
            cleanContent,
            createdAt,
            userId: senderId,
            senderName,
            channelId,
            channelName,
            mentionedUserIds: groupDMMentionedUserIds,
          });

          // XYNE-17556: deliver APP_MENTION to @mentioned installed apps that are
          // members of this group DM. Mirrors the channel path. The sender is
          // excluded here (and again in handleEventSubscriptionsForUsers) so an
          // app can never re-trigger itself in a small group DM.
          const parentMentionedAppUserIds = groupDMMentionedUserIds
            .filter(id => appUserIds.includes(id) && id !== senderId);
          if (parentMentionedAppUserIds.length > 0) {
            const appMentionAttachments = hasAttachment
              ? await messageAttachmentRepository.findByMessageId(messageId)
              : [];
            void this.handlleMessageAppEvents(AppEventType.APP_MENTION, {
              conversationId,
              messageId,
              content: htmlContent,
              cleanContent,
              createdAt,
              userId: senderId,
              senderName,
              channelId,
              channelName,
              ...(appMentionAttachments.length > 0 && {
                attachments: appMentionAttachments.map(att => ({
                  attachmentId: att.id,
                  fileName: att.originalFilename,
                  fileSize: att.size,
                  mimeType: att.mimetype,
                  fileUrl: att.url,
                })),
              }),
            }, parentMentionedAppUserIds);
          }
        }

        // Mention notifications for explicitly @mentioned users.
        if (groupDMMentionedUserIds.length > 0) {
          try {
            const { deliveredUserIds } = await notificationService.createMentionNotifications(
              groupDMMentionedUserIds,
              messageId,
              conversationId,
              channelId,
              channelName,
              senderId,
              senderName,
              cleanContent,
              this.ctx.workspaceId,
              undefined,
              false,
              false,
              senderPicture,
              prefetchedData,
              true, // isGroupDM
              preview,
            );
            allDeliveredUserIds = deliveredUserIds;
          } catch (error) {
            logger.error('[SIDE-EFFECT] GROUP_DM mention notifications failed', { error });
          }

          // Activity records for @mentioned users in GROUP_DM parent messages.
          const mentionActivities = groupDMMentionedUsers.map(u => ({
            id: uuidv4(),
            userId: u.userId,
            actorId: senderId,
            actorAction: u.mentionSource === 'direct' ? 'mentioned_user' : 'group_mention',
            actionSource: 'message' as const,
            actionSourceId: messageId,
            messageId,
            channelId,
            isThreadActivity: false,
            classification: ActivityClassification.PENDING,
          }));
          await activityService.createActivities(mentionActivities);
        }

        // DM notifications for non-mentioned recipients only.
        const mentionedSet = new Set(groupDMMentionedUserIds);
        const dmRecipientIds = groupDMMentionedUserIds.length > 0
          ? recipientIds.filter(id => !mentionedSet.has(id))
          : recipientIds;

        try {
          const { deliveredUserIds } = await notificationService.createDirectMessageNotifications(
            dmRecipientIds,
            messageId,
            conversationId,
            channelId,
            senderId,
            senderName,
            cleanContent,
            this.ctx.workspaceId,
            scopeType,
            senderPicture,
            channelName,
            prefetchedData,
            preview,
          );
          allDeliveredUserIds = [...allDeliveredUserIds, ...deliveredUserIds];
        } catch (error) {
          logger.error('[SIDE-EFFECT] Spaces DM notifications failed — sending Slack to all recipients', { error });
        }
      }

      slackRecipientEmails = getSlackRecipientEmails(recipientEmails, allDeliveredUserIds, userEmailMap);
      await slackService.sendDirectMessageNotifications(
        slackRecipientEmails,
        senderName,
        cleanContent,
        channelId
      );
    }

    // Queue Vespa indexing for message attachments in DM channels
    await this.queueVespaIndexingForAttachments(messageId);
  }

  /**
   * Queue Vespa indexing for message attachments
   * Fetches attachments by entityId (messageId) and queues them for indexing
   */
  private async queueVespaIndexingForAttachments(messageId: string): Promise<void> {
    const attachments = await db.messageAttachment.findMany({
      where: {
        entityId: messageId,
        entityType: AttachmentEntityType.CHAT
      },
      select: { id: true, createdBy: true, mimetype: true }
    });

    // Filter only supported MIME types (PDF, DOCX, TXT, MD, etc.)
    const supportedAttachments = attachments.filter(att => isSupportedMimeType(att.mimetype));

    for (const attachment of supportedAttachments) {
      const base: Parameters<typeof vespaQueue.addJob>[0] = {
        schema: fileSchema,
        docId: attachment.id,
        jobType: 'feed',
        userId: attachment.createdBy,
        workspaceId: this.ctx.workspaceId,
        app: SubApp.CHAT_ATTACHMENT,
      };
      try {
        // Name-only feed first (highest priority) so the file is searchable by
        // name in cmd+K within seconds; the full-content feed enriches the same
        // docId once the slow parse completes. Gated by FILE_NAME_ONLY_FEED_ENABLED.
        if (config.fileNameOnlyFeed.enabled) {
          await vespaQueue.addJob({ ...base, nameOnly: true });
        }
        await vespaQueue.addJob(base);
        logger.info(`[MessagesSideEffectHandler] Queued Vespa indexing (${config.fileNameOnlyFeed.enabled ? 'name-only + full' : 'full'}) for attachment ${attachment.id} in message ${messageId}`);
      } catch (error) {
        logger.error(`[MessagesSideEffectHandler] Failed to queue Vespa job for attachment ${attachment.id}:`, error);
      }
    }
  }

  /** Group-DM members @mentioned directly or via a user group, excluding the sender. */
  private async getPersonalGroupDMMentionIds(
    mentionFacts: MentionFacts,
    channelParticipants: Array<{ userId: string }>,
    senderId: string,
  ): Promise<string[]> {
    // No channelId: @channel/@here expansion isn't needed here.
    const mentioned = await this.resolveMentionedUsers(
      mentionFacts,
      this.ctx.workspaceId,
      undefined,
      undefined,
    );
    const participantIds = new Set(channelParticipants.map(p => p.userId));
    return mentionRecipients(mentioned, { participantIds, senderId }).map(u => u.userId);
  }

  /** Mentioned users, from the content's facts (the content is sealed). */
  private resolveMentionedUsers(
    mentionFacts: MentionFacts,
    workspaceId: string,
    channelId: string | undefined,
    forceChannelMention: boolean | undefined,
  ) {
    return extractAllUsersForNotificationFromDerived(mentionFacts, workspaceId, channelId, forceChannelMention);
  }

  private async handleSpecialMentionActivities(
    channelId: string,
    messageId: string,
    senderId: string,
    mentionType: '@channel' | '@here' | undefined,
    mentionedUserIds: string[] = [],
    isThreadActivity: boolean = false,
    /**
     * Lets a message that reaches the channel through this path render its own
     * activity card (slash-command artifacts) instead of the generic group
     * mention. Omitted for ordinary @channel/@here mentions.
     */
    activityOverride?: { actorAction: string; classification: ActivityClassification },
  ): Promise<void> {
    if (!mentionType) {
      return;
    }

    const processSpecialMentionUsers = async (recipientIds: string[]): Promise<void> => {
      const excludedUserSet = new Set(mentionedUserIds);
      let uniqueRecipientIds = [
        ...new Set(
          recipientIds.filter(id => id && id !== senderId && !excludedUserSet.has(id))
        ),
      ];
      if (uniqueRecipientIds.length === 0) return;

      const activities = uniqueRecipientIds.map(userId => ({
        id: uuidv4(),
        userId,
        actorId: senderId,
        actorAction: activityOverride?.actorAction ?? ('group_mention' as const),
        // Dual-write: populate both old and new columns
        actionSource: 'message' as const,
        actionSourceId: messageId,
        messageId: messageId,
        channelId,
        isThreadActivity,
        classification: activityOverride?.classification ?? ActivityClassification.PENDING,
        // Audience classification only applies to inferred broadcast audiences.
        ...(activityOverride
          ? {}
          : { classificationJobType: ActivityClassificationJobType.SPECIAL_MENTION_AUDIENCE }),
      }));
      await activityService.createActivities(activities);
    };

    if (mentionType === '@channel') {
      const channelUsers = await getChannelParticipantsForMention(channelId);
      const channelUserIds = channelUsers.map(u => u.userId);
      await processSpecialMentionUsers(channelUserIds);
      return;
    }

    if (mentionType === '@here') {
      const onlineUsers = await getOnlineChannelParticipants(channelId);
      const onlineUserIds = onlineUsers.map(u => u.userId);
      await processSpecialMentionUsers(onlineUserIds);
    }
  }

  async onDelete(job: SideEffectJobConfig): Promise<void> {
    const { entityId: messageId } = job;
    const previousValue = job.previousValue as MessagePreviousValue | undefined;
    // The content is sealed: whether it was a slash-command artifact is a fact.
    const previousFacts = previousValue ? await previousContentFacts(previousValue, this.ctx.workspaceId) : null;
    if (!previousValue || previousFacts?.slashArtifactCommand) {
      await syncMessageArtifact(db, messageId);
    }
    // Emit MESSAGE.DELETED to trigger cleanup of surface links and nudges.
    // We need conversation/channel/project context; fetch what's still available.
    try {
      const conversation = await db.conversation.findFirst({
        where: {
          OR: [{ initialMessageId: messageId }],
        },
        select: { conversationId: true, channelId: true },
      });

      const channelId = conversation?.channelId;

      void activityTrackingService.saveActivityEvent({
        user_id: this.ctx.userID,
        session_id: `side-effect-delete-${messageId}`,
        event_category: 'MESSAGE',
        event_name: 'DELETED',
        url: '',
        trigger_type: 'SYSTEM',
        platform: Platform.WEB,
        timestamp: Date.now(),
        context_metadata: {
          messageId,
          conversationId: conversation?.conversationId,
          channelId,
        },
      });
    } catch (error) {
      logger.warn('[MessagesSideEffectHandler] Failed to emit MESSAGE.DELETED event', {
        messageId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // The "not in channel" prompt is removed once acted on. Whoever it added to the
    // channel now gets the mention they missed; after "ignore" nobody joined, so
    // deliverMentionsToAddedMembers finds no member to serve and sends nothing.
    const prompt = previousValue?.metadata as
      | { messageSubtype?: string; sourceMessageId?: string; mentionedUsers?: Array<{ userId: string }> }
      | null
      | undefined;
    if (previousValue?.msgType === MessageType.SYSTEM && prompt?.messageSubtype === 'user_not_in_channel' && prompt.sourceMessageId) {
      await deliverMentionsToAddedMembers(
        prompt.sourceMessageId,
        new Set((prompt.mentionedUsers ?? []).map(u => u.userId)),
        {
          workspaceId: this.ctx.workspaceId,
          emitAppMention: (payload, appUserIds) =>
            void this.handlleMessageAppEvents(AppEventType.APP_MENTION, payload, appUserIds),
          previewText: getNotificationPreviewContent,
          dmChannelName: formatDmChannelName,
        },
      );
    }

    if (previousValue?.channelId && previousValue.conversationId && previousValue.msgType !== MessageType.SYSTEM) {
      await this.sendMessageChangeNotifications(
        NotificationType.MESSAGE_DELETED,
        messageId,
        previousValue.channelId,
        previousValue.conversationId,
        previousValue.isThreadReply,
      );
    }

    const reactions = await db.reaction.findMany({
      where: { messageId },
      select: { reactionId: true },
    });

    const reactionIds = reactions.map(r => r.reactionId);

    await Promise.allSettled([
      activityService.deleteActivitiesBySourceIds('reaction', reactionIds),
      activityService.deleteActivitiesBySource('message', messageId),
    ]);

    if (!previousValue?.conversationId) {
      return;
    }

    const conversation = await db.conversation.findUnique({
      where: { conversationId: previousValue.conversationId },
      select: { initialMessageId: true, channelId: true },
    });

    if (!conversation?.initialMessageId) {
      return;
    }

    if (conversation.initialMessageId === previousValue.messageId) {
      return;
    }

    const replies = await db.message.findMany({
      where: {
        conversationId: previousValue.conversationId,
        isDeleted: false,
        messageId: { not: conversation.initialMessageId },
        // The latest reply is written to every subscriber's activity.
        visibleTo: null,
      },
      select: { messageId: true, senderId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });

    // Sync the rollback of lastReplyAt to all conversation participants now that the message is deleted
    const newLastReplyAt = replies.length > 0 ? replies[replies.length - 1].createdAt : null;
    try {
      await db.conversationParticipant.updateMany({
        where: {
          conversationId: previousValue.conversationId,
          lastReplyAt: { not: null }, // Only update if they have a lastReplyAt (are subscribed/lurking with replies)
        },
        data: { lastReplyAt: newLastReplyAt },
      });
      logger.info('[MessagesSideEffectHandler] Rolled back lastReplyAt for participants on delete', { 
        conversationId: previousValue.conversationId, 
        newLastReplyAt 
      });
    } catch (error) {
      logger.error('[MessagesSideEffectHandler] Failed to roll back lastReplyAt on delete', {
        error: error
      });
    }

    if (previousValue.msgType === MessageType.SYSTEM) {
      return;
    }

    if (!conversation.channelId) {
      return;
    }

    let repliers: string[] = [];
    for (const reply of replies) {
      repliers = repliers.filter(id => id !== reply.senderId);
      repliers.push(reply.senderId);
    }

    const channelParticipants = await db.channelParticipant.findMany({
      where: { channelId: conversation.channelId },
      select: { userId: true },
    });
    const channelParticipantIds = new Set(channelParticipants.map(p => p.userId));

    const participants = await db.conversationParticipant.findMany({
      where: {
        conversationId: previousValue.conversationId,
        isSubscribed: true,
      },
      select: { userId: true },
    });
    const recipientUserIds = participants
      .map(p => p.userId)
      .filter(userId => channelParticipantIds.has(userId));

    if (repliers.length === 0) {
      await activityService.deleteReplyActivitiesV2(previousValue.conversationId, recipientUserIds);
      return;
    }

    const latestReply = replies[replies.length - 1];
    if (latestReply?.messageId && latestReply?.senderId) {
      if (recipientUserIds.includes(latestReply.senderId)) {
        await activityService.deleteReplyActivitiesV2(
          previousValue.conversationId,
          [latestReply.senderId]
        );
      }

      const filteredRecipients = recipientUserIds.filter(
        userId => userId !== latestReply.senderId
      );

      if (filteredRecipients.length === 0) {
        return;
      }

      await activityService.updateReplyActivitiesMetadataV2({
        conversationId: previousValue.conversationId,
        recipientUserIds: filteredRecipients,
        actorId: latestReply.senderId,
        latestReplyMessageId: latestReply.messageId,
      });
    }
  }

  async onUpdate(job: SideEffectJobConfig): Promise<void> {
    const previousValue = job.previousValue as MessagePreviousValue | undefined;
    if (!previousValue || previousValue.msgType === MessageType.SYSTEM || !previousValue.channelId) {
      return;
    }
    const currentMessage = await db.message.findUnique({
      where: { messageId: previousValue.messageId },
      select: { isDeleted: true, content: true, edited: true, visibleTo: true },
    });
    if (!currentMessage) return;

    // The content is sealed: the artifact check and "did it change" are decided on facts
    // (equal digests mean equal text).
    const factsSpec = {
      content: { slashArtifactCommand: derive.slashArtifactCommand, textDigest: derive.textDigest },
    } as const;
    const [currentFacts, previousFacts] = await Promise.all([
      readRowFacts('Message', currentMessage, factsSpec, this.ctx.workspaceId),
      previousContentFacts(previousValue, this.ctx.workspaceId),
    ]);
    const touchesArtifact =
      !!currentFacts.content?.slashArtifactCommand || !!previousFacts?.slashArtifactCommand;
    const contentChanged =
      previousFacts !== null && currentFacts.content?.textDigest !== previousFacts.textDigest;

    if (!previousValue.isDeleted && currentMessage.isDeleted) {
      if (touchesArtifact) await syncMessageArtifact(db, previousValue.messageId);
      await this.sendMessageChangeNotifications(
        NotificationType.MESSAGE_DELETED,
        previousValue.messageId,
        previousValue.channelId,
        previousValue.conversationId,
        previousValue.isThreadReply,
      );
    }

    // App/service rewrites never set `edited`, so key the emit off the content diff.
    if (!currentMessage.isDeleted && !currentMessage.visibleTo && contentChanged && previousValue.channelId) {
      // No previous content: automation payloads carry ids, not sealed text.
      void emitMessageReceived({
        messageId: previousValue.messageId,
        conversationId: previousValue.conversationId,
        channelId: previousValue.channelId,
        msgType: previousValue.msgType as MessageType,
        userId: previousValue.senderId,
        isEdit: true,
        isReply: previousValue.isThreadReply,
      });
    }

    if (currentMessage.edited && contentChanged && !currentMessage.isDeleted) {
      if (touchesArtifact) await syncMessageArtifact(db, previousValue.messageId);
      await this.sendMessageChangeNotifications(
        NotificationType.MESSAGE_EDITED,
        previousValue.messageId,
        previousValue.channelId,
        previousValue.conversationId,
        previousValue.isThreadReply,
      );
    }
  }

  private async sendMessageChangeNotifications(
    type: NotificationType,
    messageId: string,
    channelId: string,
    conversationId: string,
    isThreadReply: boolean,
  ): Promise<void> {
    try {
      // Every recipient who was notified about this message, not just the editor, so this
      // read is elevated — notifications are otherwise scoped to their own owner and mobile
      // edit/delete sync would stop silently.
      const recipients = await findMessageMobileNotificationRecipients(messageId);

      await Promise.allSettled(
        recipients.map(({ userId }) =>
          notificationService.createNotification(
            userId,
            {
              title: '',
              message: '',
              type,
              relatedEntityId: messageId,
              metadata: {
                channelId,
                conversationId,
                messageId,
                // No edited text: the content is sealed and notifications must not carry it.
                isThreadReply,
              },
            },
            { sendDesktop: false, sendMobile: true, isSilent: true }
          )
        )
      );
    } catch (err) {
      logger.warn(`[MessagesSideEffectHandler] Failed to send ${type} notifications`, {
        messageId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handlleMessageAppEvents(
    eventType: AppEventType,
    payload: AppMentionEventPayload | DMEventPayload | UserMentionedEventPayload,
    userIds: string[],
  ): Promise<void> {
    // App event delivery happens asynchronously and therefore cannot rely on
    // the sender's browser cookie. Stamp the trusted workspace from the Zero
    // context; retain every legacy payload field unchanged.
    const sender = await db.user.findUnique({
      where: { id: payload.userId },
      select: { orgMemberId: true, workspaceId: true, userType: true },
    });
    const event: BaseAppEvent = {
      eventType,
      payload: {
        ...payload,
        workspaceId: payload.workspaceId ?? this.ctx.workspaceId,
        ...(sender?.orgMemberId ? { orgMemberId: sender.orgMemberId } : {}),
      },
      timestamp: new Date().toISOString(),
    };

    try {
      // A Claw agent mentioned by a person gets the token it calls back with as that person; the
      // user table says which recipients are agents (UserType.AGENT, set when the app is installed).
      const person = sender?.orgMemberId && sender.userType !== UserType.APP && sender.userType !== UserType.AGENT && sender.userType !== UserType.BOT
        ? { workspaceId: sender.workspaceId, memberId: sender.orgMemberId }
        : undefined;
      const agentIds = eventType === AppEventType.APP_MENTION && person && clawUserTokensEnabled()
        ? (await db.user.findMany({ where: { id: { in: userIds }, userType: UserType.AGENT }, select: { id: true } })).map(u => u.id)
        : [];
      const token = person && agentIds.length > 0
        ? mintClawUserToken({ sub: payload.userId, workspaceId: person.workspaceId, memberId: person.memberId })
        : undefined;
      if (!token) {
        await handleEventSubscriptionsForUsers(event, userIds);
      } else {
        const agents = new Set(agentIds);
        const others = userIds.filter(id => !agents.has(id));
        if (others.length > 0) await handleEventSubscriptionsForUsers(event, others);
        await handleEventSubscriptionsForUsers({ ...event, payload: { ...event.payload, clawUserToken: token } }, agentIds);
      }
    } catch (error) {
      logger.error(`Failed to handle message app events`, {
        eventType,
        payload,
        userIds,
        error: error,
      });
    }
  }

  /**
   * Deliver a USER_MENTIONED event to the Digital Twin app ONLY, resolved at
   * WORKSPACE scope (by config.digitalTwinAppEmail → the twin bot user's email),
   * so the twin fires for @mentions in ANY channel type — public/private and group
   * DMs — even when the twin app was never added to the channel. This is
   * ADDITIVE: it does not change delivery to any other app. The existing
   * channel-scoped delivery still handles apps that are channel members.
   *
   * `alreadyNotifiedAppUserIds` (e.g. the channel-scoped observer recipients)
   * is used to de-dupe: if the twin already received the event via the existing
   * flow (it IS a channel member), we skip the workspace-scoped send. No-op when
   * there are no mentioned users, the feature is unconfigured, or the workspace
   * has no twin app installed.
   */
  private async emitUserMentionedToTwin(
    workspaceId: string,
    payload: UserMentionedEventPayload,
    alreadyNotifiedAppUserIds: string[] = [],
  ): Promise<void> {
    if (!payload.mentionedUserIds || payload.mentionedUserIds.length === 0) return;
    const twinEmail = config.digitalTwinAppEmail;
    if (!twinEmail) return; // feature disabled when unconfigured
    try {
      const twin = await installedAppsRepository.findTwinByWorkspaceId(workspaceId, twinEmail);
      if (!twin?.userId) return;
      // Don't double-deliver: skip if the twin is the sender, or was already
      // notified via the existing channel-scoped path (it's a channel member).
      if (twin.userId === payload.userId) return;
      if (alreadyNotifiedAppUserIds.includes(twin.userId)) return;
      const event: BaseAppEvent = {
        eventType: AppEventType.USER_MENTIONED,
        payload,
        timestamp: new Date().toISOString(),
      };
      await handleEventSubscriptionsForUsers(event, [twin.userId]);
    } catch (error) {
      logger.error('[emitUserMentionedToTwin] Failed to deliver USER_MENTIONED to twin', {
        workspaceId,
        error: error,
      });
    }
  }

  /**
   * Handle bot mentions - trigger bot execution when @mentioned in channels/threads
   */
  private async handleBotMentions(
    message: { messageId: string; senderId: string; content: UnreadableString; conversationId: string },
    mentionedUserIds: string[],
    conversation: { channelId: string; initialMessageId: string | null },
    channel: { id?: string; name: string | null; scopeType: string | null } | null,
    sender: { name: string; userType?: string } | null,
    channelParticipants: Array<{ userId: string; user: { email: string; name: string } }>
  ): Promise<void> {
    try {
      // ACL CHECK: Verify sender is a channel participant before proceeding
      const isSenderParticipant = channelParticipants.some(p => p.userId === message.senderId);
      if (!isSenderParticipant) {
        logger.warn('[BOT-MENTION] Sender is not a channel participant, skipping bot mention handling', {
          messageId: message.messageId,
          senderId: message.senderId,
          channelId: channel?.id || conversation.channelId,
        });
        return;
      }

      // Skip if DM channel (already handled by mutator auto-response)
      if (channel?.scopeType === ChannelScopeType.DM || channel?.scopeType === ChannelScopeType.GROUP_DM) {
        return;
      }

      // CRITICAL FIX: Skip bot messages to prevent infinite loops
      // When a bot responds, its response message would trigger this again
      if (sender?.userType === UserType.BOT) {
        logger.debug('[BOT-MENTION] Skipping bot message to prevent infinite loop', {
          messageId: message.messageId,
          senderId: message.senderId,
        });
        return;
      }

      // Check if this is a thread reply
      const isThreadReply = conversation.initialMessageId && conversation.initialMessageId !== message.messageId;

      // Bot users among the explicit @mentions (a fact of the sealed content)
      const botMentions = await extractBotMentions(mentionedUserIds);

      // Thread continuation: if the user replies in a thread that was started by a bot
      // (with no explicit @mention), auto-route to that same bot. This allows natural
      // back-and-forth conversation without requiring explicit @mentions on every reply.
      let threadBotInfo: { botUserId: string; botId: string; botDefinition: BotDefinition } | null = null;
      if (isThreadReply && botMentions.length === 0 && conversation.initialMessageId) {
        // Get initial message with sender details
        const initialMessage = await db.message.findUnique({
          where: { messageId: conversation.initialMessageId },
          select: {
            senderId: true,
            sender: {
              select: {
                id: true,
                userType: true,
              }
            }
          },
        });

        if (initialMessage?.sender && initialMessage.sender.userType === UserType.BOT) {
          // Look up the bot catalog entry by DB user id instead of parsing the email
          const dbUserId = initialMessage.sender.id;
          const botEntry = botCatalog.getAll().find(
            e => botCatalog.getDbUserId(e.definition.id) === dbUserId
          );
          const botDefinition = botEntry?.definition;

          if (botEntry && botDefinition) {
            threadBotInfo = {
              botUserId: dbUserId,
              botId: botDefinition.id,
              botDefinition,
            };
          }
        }
      }

      // If no explicit mentions and not a bot thread, skip
      if (botMentions.length === 0 && !threadBotInfo) {
        return;
      }

      // Process explicit mentions or thread bot
      const botsToProcess = botMentions.length > 0
        ? botMentions
        : (threadBotInfo ? [threadBotInfo] : []);

      // Process each bot (explicit mentions or thread bot)
      for (const { botUserId, botId, botDefinition } of botsToProcess) {
        try {
          // SAFETY FIX: Check if botDefinition exists before accessing properties
          if (!botDefinition) {
            logger.warn('[BOT-MENTION] Bot definition not found, skipping', { botId });
            continue;
          }

          // Only explicitly chat-enabled bots respond to channel/thread @mentions
          if (!CHAT_ENABLED_BOT_IDS.has(botId)) {
            continue;
          }

          // The question is the message as plain text (for an explicit mention, without the
          // bot's own mention span), composed from the sealed content; the fallback stands in
          // when it is empty.
          const isFirstMessageInThread = conversation.initialMessageId === message.messageId;
          const question = await this.composeBotQuestion(
            message.content,
            threadBotInfo ? null : botUserId,
            (isFirstMessageInThread || !conversation.initialMessageId)
              ? 'What all can you do and how can you help me?'
              : 'What happened in this thread until now?',
          );

          await executeBotForMention({
            bot: { botUserId, botId, botDefinition },
            message,
            conversation,
            question,
            sender,
            channelParticipants,
          });
        } catch (botError) {
          logger.error('[BOT-MENTION] Failed to execute bot', {
            botId,
            messageId: message.messageId,
            error: botError,
          });
        }
      }
    } catch (error) {
      logger.error('[BOT-MENTION] Error handling bot mentions', {
        messageId: message.messageId,
        error: error,
      });
    }
  }

  /**
   * The question a bot is asked: the message's text (HTML stripped), without the bot's own
   * mention span when `botUserId` is given; `fallback` when that leaves nothing.
   */
  private async composeBotQuestion(
    content: UnreadableString,
    botUserId: string | null,
    fallback: string,
  ): Promise<UnreadableString | string> {
    const workspaceId = this.ctx.workspaceId;
    let html = content;
    if (botUserId) {
      const stripped = await composeSafe({ template: botMentionQuestionHtmlTemplate, inputs: { content, botUserId } }, { workspaceId });
      if (!stripped.unchanged) html = stripped.value;
    }
    const question = await composeSafe(
      { template: joinTextTemplate, inputs: { parts: [{ sealed: html, steps: ['stripHtml'], fallback }] } },
      { workspaceId },
    );
    return question.unchanged ? fallback : question.value;
  }
}
