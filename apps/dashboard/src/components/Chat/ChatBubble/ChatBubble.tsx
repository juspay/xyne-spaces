import React, { useState, useRef, useEffect, useId, useMemo } from 'react';
import { useAskAIAvailable } from '../../../contexts/AskAIAvailabilityContext';
import { useZero } from '../../../hooks/useZero';
import { useSummaryCache } from '../../../hooks/useSummaryQuery';
import { MessageBubble } from '../../ui/MessageBubble/MessageBubble';
import { LinkPreview } from '../LinkPreview/LinkPreview';
import { InternalMessagePreview } from '../LinkPreview/InternalMessagePreview';
import { CallLinkPreview } from '../LinkPreview/CallLinkPreview';
import { CanvasPreview } from '../../Canvas/CanvasPreview';
import { TicketActivityMessage } from '../TicketActivityMessage/TicketActivityMessage';
import { ConversationTabContext } from '../ConversationTabContext';

import { hoveredMessage } from './hoveredMessageRef';
import { usePendingByMessageId } from '@xyne/shared/messages';
import {
  registerMessageHoverActions,
  unregisterMessageHoverActions,
  type MessageHoverToolbarActions,
} from '../HoverActionsToolbar/messageHoverActionsRegistry';
import { useAuthContext } from '../../../providers/AuthProvider';
import { ClawDeviceApproval } from '../../ClawDeviceApproval/ClawDeviceApproval';
import { clawApprovalFor, startAfterApproval } from '../../../services/claw/clawAgentApproval';
import { ChatInput } from '../ChatInput';
import { usePin } from '../../../hooks/usePin';
import { useMessageEdit } from '../../../providers/EditProvider';
import { toast } from 'sonner';
import { useRouterSelector, useStableNavigate } from '../../../hooks/useStableRouter';
import {
  MessageType,
  BookmarkEntityType,
  ChannelType,
  ChannelScopeType,
  parseForwardedMessageXml,
  parsePreviewMd,
  isDeskChannelType,
  resolveConversationAnchorType,
  UserType,
  containsDlpToken,
  stripDlpTokens,
  type ConversationAnchorType,
} from '@xyne/shared';
import { mutators } from '../../../zero/mutators';
// Disabled (LLM)
// import { MessageTags } from '../../tags/MessageTags';
// import { useIntersectionObserver } from '../../../hooks/useIntersectionObserver';
import { convertHtmlToBlocks } from './ChatBubble.utils';
import { sanitizeHtmlString } from '../../../utils/sanitizer';
import { isSlashCommandArtifactMessage } from '../SlashCommandArtifacts';
import { cn } from '../../../utils/classNames';
import { copyHtmlToClipboard, markdownToHtml } from '../../../utils/clipboardUtils';
import { RenderMessageWithHTML } from '../RenderMessageWithHTML/RenderMessageWithHTML';
import { getEmojiFontSizeClass } from '../../../utils/emojiUtils';
import ReplyLayoutV2 from '../ReplyLayout/ReplyLayoutV2';
// Disabled (LLM)
// import { ThreadTags, parseThreadTypes, useSetThreadTypes } from '../../tags/ThreadTags';
// import { useShowThreadTags } from '../../../hooks/useShowThreadTags';
import { CallLayout } from '../CallLayout';
import { Dialog } from '../../ui/Dialog/Dialog';
import { Button } from '../../ui/Button/Button';
import { formatRelativeTimestamp } from '../../../utils/dateUtils';
import { isMessageEditable } from '../../../utils/chatUtils';
import { v4 as uuidv4 } from 'uuid';
import { X } from 'lucide-react';
import Avatar from '../../ui/Avatar/Avatar';
import {
  extractOriginFromHash,
  extractMessageIdFromHash,
  createMessagePreview,
} from '../ChatList/ChatListUtils';
import { useUserBookmarks } from '../../../hooks/useUserBookmarks';
import { useChannel } from '../../../hooks/useChannels';
import { useIntentCallSuggestion } from '../../../stores/intentCallSuggestionStore';
import { IntentCallSuggestionCard } from '../IntentCallSuggestion';
import { useIsDmReadOnly } from '../../../hooks/useIsDmReadOnly';
import { usePlatform } from '../../../hooks/usePlatform';
import { logger, Event } from '../../../utils/logger';
import { MessageActionsDrawer } from '../MessageActionsDrawer/MessageActionsDrawer';
import { useUser } from '../../../hooks/useUsers';
import { fetchFile } from '../../../services/clients/fileFetchService';
import { isImageFile } from '../MessageAttachment/utils';
import { useClipboard } from '../../../hooks/useClipboard';
import {
  ConversationWithTicket,
  MessageWithOptionalNudgeCounts,
} from '../../ui/MessageBubble/MessageBubble.types';
import { useShareableOrigin } from '../../../hooks/useShareableOrigin';
import { SubTicketModal } from '../../Tickets/SubTicketModal/SubTicketModal';
import { CreateTicketModal } from '../../Tickets/CreateTicketModal/CreateTicketModal';
import { discussionTitleOfBody } from '../ChatInput/ChatInput.utils';
import { ForwardMessageForm } from '../ForwardMessageModal/ForwardMessageModal';
import { ShareHiddenValuesDialog } from '../ShareHiddenValuesDialog/ShareHiddenValuesDialog';
import { xyneAIActor, type ThreadInfo } from '../../../machines/xyneAIMachine';
import DOMPurify from 'dompurify';
import { CallParticipantsSelectionModal } from '../../Call/CallParticipantsSelectionModal';
import { AttachmentRef } from '../../../machines/attachmentViewerMachine';
import {
  getInitialMessageFromConversation,
  getParentMessageFromConversation,
} from '../../../utils/conversationMessageHelpers';
import {
  isUndecryptableMessage,
  UNDECRYPTABLE_MESSAGE_TEXT,
} from '../../../utils/undecryptableMessage';
import {
  MESSAGE_REMINDER_MENU_OPTIONS,
  REMINDER_TIME_OPTIONS,
  calculateCustomReminderTime,
  calculateReminderTime,
  createReminderMessagePreview,
  formatReminderDueIn,
  getReminderFromMetadata,
  upsertReminderMetadataWithContext,
} from '../utils/bookmarkUtils';
import type { ReminderMenuOption, ReminderTimeOption } from '../utils/bookmarkUtils';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/Select';
import { DatePicker } from '../../ui/DatePicker/DatePicker';
import { appsService, type AppShortcutWithApp } from '../../../services/Apps/appsService';
import { useChannelShortcuts } from '../../../hooks/useChannelAppCommands';
import { ShortcutPickerModal } from '../../Apps/ShortcutPickerModal/ShortcutPickerModal';
import { sendRecordingEvent, useRecordingStore } from '../../../hooks/useRecordingStore';
import { getRecordingDefaultLayout } from '../../../hooks/useRecordingDefaultLayout';
import { parseRecordingShareMessage } from '../../ui/MessageBubble/recordingShareMessage';

export interface ThreadData {
  replyCount: number;
  lastActivityAt?: number;
  onOpenThread?: (e?: React.MouseEvent) => void;
  conversation?: ConversationWithTicket;
}

interface ChatBubbleProps {
  message: MessageWithOptionalNudgeCounts;
  channelId: string;
  projectId?: string | undefined;
  channelScopeType?: ChannelScopeType | undefined;
  replies?: ThreadData;
  showAvatar?: boolean;
  draft?: string | undefined;
  hasDraftAttachments?: boolean;
  conversation?: ConversationWithTicket;
  variant?: 'default' | 'pinned';
  context?: 'channel' | 'thread';
  isFirstInThread?: boolean;
  isTicketThread?: boolean;
  onEmojiPickerOpenChange?: (isOpen: boolean) => void;
  allThreadAttachments?: AttachmentRef[];
  disableAskAI?: boolean;
  searchItemView?: boolean;
  onUserClick?: (userId: string) => void;
  spawnedTicketMessageIds?: ReadonlySet<string> | undefined;
  isPrevActivity?: boolean;
  isNextActivity?: boolean;
  linkedConversationId?: string | null;
  /** Message ID to highlight when this bubble is rendered in a thread context (e.g. search screen sidebar). */
  highlightMessageId?: string | null;
  /** Tag being inspected from the thread header; messages carrying it show a chip. */
  inspectedTag?: string | null;
  afterTextContent?: React.ReactNode;
  showIntentSuggestion?: boolean;
}

export const ChatBubble: React.FC<ChatBubbleProps> = ({
  message,
  channelId,
  channelScopeType,
  replies: repliesProp,
  showAvatar,
  conversation,
  draft,
  hasDraftAttachments,
  variant = 'default',
  context = 'channel',
  isFirstInThread = false,
  isTicketThread = false,
  onEmojiPickerOpenChange,
  allThreadAttachments,
  disableAskAI = false,
  searchItemView = false,
  onUserClick,
  spawnedTicketMessageIds,
  isPrevActivity = false,
  isNextActivity = false,
  linkedConversationId,
  highlightMessageId,
  // Disabled (LLM)
  // inspectedTag = null,
  afterTextContent,
  showIntentSuggestion = false,
}) => {
  const { user } = useAuthContext();
  // Off inside hosts that embed chat for one purpose (the related-context popup).
  const askAIAvailable = useAskAIAvailable();
  const { copyImage } = useClipboard();
  const [isCreateTicketModalOpen, setIsCreateTicketModalOpen] = useState(false);
  const [isSubTicketModalOpen, setIsSubTicketModalOpen] = useState(false);
  const [isActionsDrawerOpen, setIsActionsDrawerOpen] = useState(false);
  const [isReminderOptionsOpen, setIsReminderOptionsOpen] = useState(false);
  const [isCustomReminderModalOpen, setIsCustomReminderModalOpen] = useState(false);
  const [customReminderDate, setCustomReminderDate] = useState<Date | null>(new Date());
  const [customReminderTime, setCustomReminderTime] = useState<ReminderTimeOption>('09:00');
  const [showParticipantsModal, setShowParticipantsModal] = useState(false);
  const zero = useZero();
  const { onMessageChange } = useSummaryCache();
  const { togglePin } = usePin();
  const navigate = useStableNavigate();
  const shareableOrigin = useShareableOrigin();
  // Router state through narrow selectors: rendered once per message, this component
  // otherwise re-rendered on every navigation anywhere in the app.
  const locationHash = useRouterSelector(snapshot => snapshot.location.hash);
  // A repeat navigation to the same hash has to re-flash the highlight.
  const hashNavigationKey = useRouterSelector(snapshot =>
    snapshot.location.hash ? snapshot.location.key : '',
  );
  const conversationId = useRouterSelector(snapshot => snapshot.params['conversationId']);
  const { isEditingMessage, requestEdit, stopEditing } = useMessageEdit();
  // channelHasBoards rides on the context rather than a per-bubble query: it is
  // constant per channel and this component renders once per message.
  const { setSkipMarkAsRead, channelHasBoards } = React.useContext(ConversationTabContext);
  const { isMobile } = usePlatform();
  const channel = useChannel(channelId);
  // Get sender info from useUser hook
  const sender = useUser(message.senderId);

  // Message shortcuts — fetched per channel, used by HoverActionsToolbar
  const messageShortcuts = useChannelShortcuts(channelId, 'MESSAGE');
  const [shortcutModalOpen, setShortcutModalOpen] = useState(false);

  const messageConversationId = message.conversationId;

  const hasActiveCallForConversation = useMemo(() => {
    return !!conversation?.callId;
  }, [conversation?.callId]);

  const isMessageDeleted = message.isDeleted;

  const [isHighlighted, setIsHighlighted] = useState(false);

  useEffect(() => {
    const highlightedConversationId = linkedConversationId ?? extractOriginFromHash(locationHash);
    const highlightedMessageId = extractMessageIdFromHash(locationHash);

    let shouldHighlight = false;
    if (context === 'thread') {
      if (highlightedMessageId) {
        // Standard URL-hash navigation (e.g. from popup modal)
        shouldHighlight =
          message.conversationId === highlightedConversationId &&
          message.messageId === highlightedMessageId;
      } else if (highlightMessageId) {
        // Prop-only path: search screen sidebar passes the matched message ID explicitly.
        shouldHighlight = message.messageId === highlightMessageId;
      }
    } else if (context === 'channel' && highlightedConversationId && conversation !== undefined) {
      shouldHighlight = conversation.conversationId === highlightedConversationId;
    }

    if (shouldHighlight) {
      setIsHighlighted(false);
      requestAnimationFrame(() => setIsHighlighted(true));
    } else {
      setIsHighlighted(false);
    }
  }, [
    hashNavigationKey,
    locationHash,
    linkedConversationId,
    highlightMessageId,
    context,
    message.conversationId,
    message.messageId,
    conversation?.conversationId,
  ]);
  const [showLinkPreview, setShowLinkPreview] = useState(true);
  const [showCanvasPreview, setShowCanvasPreview] = useState(true);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isEmojiPickerOpen, setIsEmojiPickerOpen] = useState(false);
  const [isForwardModalOpen, setIsForwardModalOpen] = useState(false);
  const [isShareHiddenValuesOpen, setIsShareHiddenValuesOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isScrollingRef = useRef(false);
  const pressTimerRef = useRef<NodeJS.Timeout | null>(null);
  const touchEndedInsideRef = useRef(false);

  const { isEntityBookmarked, getBookmarkByEntity } = useUserBookmarks();

  const messageBookmark = getBookmarkByEntity(message.messageId, BookmarkEntityType.MESSAGE);
  const isBookmarked =
    messageBookmark !== undefined ||
    isEntityBookmarked(message.messageId, BookmarkEntityType.MESSAGE);
  const activeReminder = getReminderFromMetadata(messageBookmark?.metadata);
  const isReminderSet = !!activeReminder;
  const reminderDueInLabel = activeReminder?.remindAt
    ? formatReminderDueIn(activeReminder.remindAt)
    : undefined;

  const metadata = message?.metadata as Record<string, unknown> | null;

  // An ephemeral card has no thread to open. A channel-level one carries a
  // conversationId synthesized at post time that names no row in the database, so
  // the thread view would come up empty and any reply would be rejected by the
  // messages ACL ("conversation or channel does not exist"); a thread-posted one
  // is already inside its thread. Either way the affordance is wrong, so drop it.
  //
  // Dropped here rather than at each call site because `replies.onOpenThread` is
  // the single gate for every entry point — hover toolbar, mobile long-press, the
  // reply-count strip and the bubble action all read it — so removing it once
  // closes all of them and cannot be missed when another is added.
  //
  // Matches Slack, where a channel-level ephemeral message has no thread
  // affordance at all.
  const replies = ((): typeof repliesProp => {
    if (!repliesProp || metadata?.['__xyneEphemeral'] !== true) return repliesProp;
    const withoutThread = { ...repliesProp };
    delete withoutThread.onOpenThread;
    return withoutThread;
  })();

  // Shared recording and call anchors both use entity-specific actions.
  const isSharedEntityMessage =
    metadata?.['isRecordingMessage'] === true || metadata?.['isCallShareMessage'] === true;

  // Both internal and external link previews are stored in link_preview_md.
  // Memoized: ChatBubble re-renders on every hover, and parsing per render
  // made cursor sweeps across messages spike CPU.
  const previewResult = useMemo(
    () => parsePreviewMd(message.link_preview_md),
    [message.link_preview_md],
  );
  const isThreadOpen = conversation?.conversationId === conversationId;

  const isMentionUserAddition = metadata && metadata['messageSubtype'] === 'user_not_in_channel';

  // Check if message has a ticket associated with it
  const hasTicket = metadata && metadata['ticketId'] !== undefined;

  // Ticket backing this thread (for ticket threads)
  const threadTicketId = useMemo(() => {
    if (context !== 'thread' || !isTicketThread || !conversation) return '';
    const initMsg = getInitialMessageFromConversation(conversation) ?? conversation.initialMessage;
    return ((initMsg?.metadata as Record<string, unknown>)?.['ticketId'] as string) || '';
  }, [context, isTicketThread, conversation]);

  // Mark activities as read when message becomes visible
  // const observerRef = useIntersectionObserver(() => {
  //   void zero.mutate(mutators.activities.markActivitiesSeenByMessageId({
  //     messageId: message.messageId,
  //   });
  // });

  useEffect(() => {
    onEmojiPickerOpenChange?.(isEmojiPickerOpen);
  }, [isEmojiPickerOpen, onEmojiPickerOpenChange]);

  const handleActionsDrawerOpenChange = (open: boolean): void => {
    setIsActionsDrawerOpen(open);
    if (pressTimerRef.current) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }

    // Dismiss keyboard when opening the drawer on mobile
    if (open && isMobile) {
      // Blur any active input/textarea to dismiss keyboard
      const activeElement = document.activeElement as HTMLElement;
      if (
        activeElement &&
        (activeElement.tagName === 'INPUT' ||
          activeElement.tagName === 'TEXTAREA' ||
          activeElement.isContentEditable)
      ) {
        activeElement.blur();
      }
    }
  };

  const handleCreateTicket = (): void => {
    setIsCreateTicketModalOpen(true);
  };

  const handleTicketCreated = (_ticket: unknown): void => {
    setIsCreateTicketModalOpen(false);
    toast.success('Success', {
      description: 'Ticket created successfully',
      duration: 3000,
    });
  };

  const handleCreateSubTicket = (): void => {
    setIsSubTicketModalOpen(true);
  };

  const handleAskAI = (): void => {
    // Get conversation ID from message context
    const conversationId = conversation?.conversationId || message.conversationId;
    if (!conversationId) return;

    // Extract plain text from message content
    let previewText = '';
    const content = message.content;

    if (isUndecryptableMessage(content)) {
      previewText = UNDECRYPTABLE_MESSAGE_TEXT;
    } else if (content && typeof content === 'string') {
      const parser = new DOMParser();
      const doc = parser.parseFromString(stripDlpTokens(content), 'text/html');
      const textContent = doc.body.textContent || '';
      previewText = textContent.trim().substring(0, 100);
    }

    // Get attachment IDs from the message (if any)
    const attachmentIds = message.attachments?.map((att: { id: string }) => att.id) || [];

    // If no text content but has attachments, show "Attachment"
    if (!previewText && attachmentIds.length > 0) {
      previewText =
        attachmentIds.length === 1 ? 'Attachment' : `${attachmentIds.length} Attachments`;
    }

    const threadInfo: ThreadInfo = {
      conversationId,
      channelId,
      senderName: sender?.name || 'Unknown',
      previewText,
      ...(message.senderId && { senderId: message.senderId }),
      ...(message.messageId && { messageId: message.messageId }),
      isThreadMessage: context === 'thread',
      ...(attachmentIds.length > 0 && { attachmentIds }),
    };

    // Open XyneAI with thread context but always start a fresh chat
    // This shows the thread header but doesn't load old conversation
    xyneAIActor.send({
      type: 'OPEN',
      trackSource: 'message_bubble',
      channelId,
      threadInfo,
      startFreshChat: true,
    });
  };

  const handleEditInCanvas = (): void => {
    void (async (): Promise<void> => {
      try {
        const sanitizedContent = sanitizeHtmlString(message.content);
        const blocks = await convertHtmlToBlocks(sanitizedContent);
        // Navigate to new canvas route with state for editing message
        void navigate('/chat/canvas/new', {
          state: {
            mode: 'edit-message',
            messageId: message.messageId,
            initialContent: blocks,
            channelId: channelId,
          },
        });
      } catch {
        toast.error('Error', {
          description:
            'Failed to convert message to canvas format. The message may contain invalid formatting.',
          duration: 3000,
        });
      }
    })();
  };

  const handlePinMessage = (): void => {
    if (!conversation) return;
    togglePin(conversation.conversationId);
  };

  const handleEditMessage = (): void => {
    requestEdit(message.messageId, () => {
      // Scroll the message into view when editing starts
      setTimeout(() => {
        if (containerRef.current) {
          containerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 100); // Small delay to ensure the editor is rendered
    });
  };

  const handleDeleteMessage = (): void => {
    setShowDeleteConfirm(true);
  };

  const handleConfirmDelete = async (): Promise<void> => {
    setIsDeleting(true);

    try {
      const result = zero.mutate(mutators.messages.delete({ messageId: message.messageId }));
      const serverResult = await result.server;
      if (serverResult.type === 'error') {
        throw new Error(serverResult.error.message);
      }
      // Invalidate summary cache when message is deleted
      onMessageChange(message['conversationId'], channelId);
      logger.info(Event.MESSAGE_DELETED, {
        messageId: message.messageId,
        channelId,
        conversationId: message['conversationId'],
      });
      toast.success('Message deleted', {
        description: 'Your message has been deleted successfully',
        duration: 3000,
      });
      setShowDeleteConfirm(false);
    } catch (error) {
      logger.error(Event.MESSAGE_DELETE_FAILED, {
        messageId: message.messageId,
        channelId,
        error: error instanceof Error ? error.message : String(error),
      });
      toast.error('Delete failed', {
        description: 'Could not delete the message',
        duration: 3000,
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleInitiateCall = (): void => {
    setShowParticipantsModal(true);
  };

  // Starts a headless ("take notes") recording anchored to this message's
  // thread — directly via the recording store (no navigation), same as the
  // ThreadPannel "Take notes" button. Only rendered for the thread's root
  // message (see HoverActionsToolbar's messageId === initialMessageId gate).
  const recordingStatus = useRecordingStore(ctx => ctx.status);
  const handleStartRecordingFromMessage = (): void => {
    const targetConversationId = conversation?.conversationId || message.conversationId;
    if (!targetConversationId || !channelId) return;
    if (recordingStatus !== 'idle' && recordingStatus !== 'error') {
      toast.info('A recording is already in progress');
      return;
    }
    sendRecordingEvent({ type: 'clearTranscripts' });
    sendRecordingEvent({
      type: 'startRecording',
      defaultLayout: getRecordingDefaultLayout(),
      conversationId: targetConversationId,
      channelId,
    });
    toast.success('Recording started', {
      description: 'Taking notes in the background \u2014 open Recordings anytime to view it live.',
    });
  };

  const handleAddBookmark = (): void => {
    try {
      const addResult = zero.mutate(
        mutators.bookmark.add({
          entityId: message.messageId,
          entityType: BookmarkEntityType.MESSAGE,
          bookmarkId: uuidv4(),
          metadata: null,
          timestamp: Date.now(),
        }),
      );

      // Keep "Add bookmark" bookmark-only by force-clearing reminder metadata
      // after add/restore (handles stale runtimes and racey restore flows).
      void addResult.server
        .then(() => {
          void zero.mutate(
            mutators.bookmark.updateMetadata({
              entityId: message.messageId,
              entityType: BookmarkEntityType.MESSAGE,
              metadata: null,
              timestamp: Date.now(),
            }),
          );
        })
        .catch(() => undefined);
    } catch {
      toast.error('Action failed', {
        description: 'Could not add bookmark',
        duration: 3000,
      });
    }
  };

  const handleToggleBookmark = (): void => {
    if (isBookmarked) {
      try {
        void zero.mutate(
          mutators.bookmark.remove({
            entityId: message.messageId,
            entityType: BookmarkEntityType.MESSAGE,
            timestamp: Date.now(),
            markAsDone: false,
          }),
        );
      } catch {
        toast.error('Action failed', {
          description: 'Could not remove bookmark',
          duration: 3000,
        });
      }
      return;
    }

    handleAddBookmark();
  };

  const applyReminderAt = (remindAt: Date): void => {
    const remindAtISO = remindAt.toISOString();
    const existingBookmark = getBookmarkByEntity(message.messageId, BookmarkEntityType.MESSAGE);
    const reminderMetadata = upsertReminderMetadataWithContext(
      existingBookmark?.metadata,
      remindAtISO,
      {
        messagePreview: createReminderMessagePreview(message.content),
        conversationId: message.conversationId,
        initialMessageId: conversation?.initialMessageId,
        ...(channel?.id && { channelId: channel.id }),
        ...(channel?.name && { channelName: channel.name }),
        ...(channel?.scopeType && { channelScopeType: String(channel.scopeType) }),
        ...(sender?.name && { senderName: sender.name }),
      },
    );

    if (existingBookmark) {
      void zero.mutate(
        mutators.bookmark.updateMetadata({
          entityId: message.messageId,
          entityType: BookmarkEntityType.MESSAGE,
          metadata: reminderMetadata,
          timestamp: Date.now(),
        }),
      );
      return;
    }

    const addResult = zero.mutate(
      mutators.bookmark.add({
        entityId: message.messageId,
        entityType: BookmarkEntityType.MESSAGE,
        bookmarkId: uuidv4(),
        metadata: reminderMetadata,
        timestamp: Date.now(),
      }),
    );

    // Keep reminder metadata consistent when bookmark creation and reminder updates happen quickly.
    void addResult.server
      .then(() => {
        void zero.mutate(
          mutators.bookmark.updateMetadata({
            entityId: message.messageId,
            entityType: BookmarkEntityType.MESSAGE,
            metadata: reminderMetadata,
            timestamp: Date.now(),
          }),
        );
      })
      .catch(() => undefined);
  };

  const ensureMessageBookmarked = (): void => {
    const existingBookmark = getBookmarkByEntity(message.messageId, BookmarkEntityType.MESSAGE);
    if (existingBookmark) {
      return;
    }

    handleAddBookmark();
  };

  const handleOpenReminderOptions = (): void => {
    ensureMessageBookmarked();
    setIsReminderOptionsOpen(true);
  };

  const handleReminderPresetSelect = (option: ReminderMenuOption, e?: React.MouseEvent): void => {
    e?.stopPropagation();

    if (option === 'custom') {
      setIsReminderOptionsOpen(false);
      setIsCustomReminderModalOpen(true);
      return;
    }

    const remindAt = calculateReminderTime(option);
    if (!remindAt) return;

    applyReminderAt(remindAt);
    setIsReminderOptionsOpen(false);
  };

  const handleSaveCustomReminder = (): void => {
    if (!customReminderDate) {
      return;
    }

    const remindAt = calculateCustomReminderTime(customReminderDate, customReminderTime);
    if (remindAt.getTime() <= Date.now()) {
      toast.error('Please choose a future time for reminder');
      return;
    }
    applyReminderAt(remindAt);
    setIsCustomReminderModalOpen(false);
  };

  const customReminderDatePickerId = `message-reminder-date-${message.messageId}`;
  const customReminderTimeSelectId = `message-reminder-time-${message.messageId}`;

  const onCopyLink = (): void => {
    // Get conversation ID from conversation object or fallback to message
    const conversationId = conversation?.conversationId || message.conversationId;
    // Include the message's createdAt (epoch ms) as a temporal anchor. Without it
    // the receiver resolves the target via a Zero-cache ID lookup that is slow or
    // misses for older, uncached messages, so the link lands at the bottom of the
    // channel instead of on the linked message.
    const linkCreatedAt = conversation?.createdAt ?? message.createdAt;
    const createdAtParam =
      typeof linkCreatedAt === 'number' && Number.isFinite(linkCreatedAt)
        ? `&createdAt=${linkCreatedAt}`
        : '';
    let messageLink = '';
    if (conversationId) {
      if (context === 'thread') {
        // Thread message: include full path with conversation + messageId in hash
        messageLink = `${shareableOrigin}/chat/dir/${channelId}/${conversationId}#origin=${conversationId}&messageId=${message.messageId}${createdAtParam}`;
      } else {
        // Channel message: only channel in path, conversation in hash
        messageLink = `${shareableOrigin}/chat/dir/${channelId}#origin=${conversationId}${createdAtParam}`;
      }
    }

    navigator.clipboard
      .writeText(messageLink)
      .then(() => {
        toast.success('Link copied', {
          description: 'Message link copied to clipboard',
          duration: 3000,
        });
      })
      .catch(() => {
        toast.error('Failed to copy', {
          description: 'Could not copy link to clipboard',
          duration: 3000,
        });
      });
  };

  const handleCopyMessage = (): void => {
    if (message?.content) {
      // Check if this is markdown content (e.g., call summaries)
      const isMarkdownContent = metadata?.['contentFormat'] === 'markdown';

      // For forwarded messages, extract the actual content from the XML structure
      const contentToCopy =
        message.msgType === MessageType.FORWARDED
          ? parseForwardedMessageXml(message.content)?.content || message.content
          : message.content;

      // Convert markdown to HTML if needed, then normalize headings to bold paragraphs
      const copyPromise = isMarkdownContent
        ? markdownToHtml(contentToCopy)
            .then(html => copyHtmlToClipboard(html))
            .catch(error => {
              logger.warn(Event.FRONTEND_ERROR, {
                type: 'migrated_console_warn',
                message: String('Markdown processing failed, falling back to raw content:'),
                context: [error],
              });
              return copyHtmlToClipboard(contentToCopy);
            })
        : copyHtmlToClipboard(contentToCopy);

      copyPromise
        .then(() => {
          toast.success('Message copied to clipboard');
        })
        .catch(() => {
          toast.error('Could not copy message to clipboard');
        });

      // Also copy plain text with emoji replacement (only if there are emoji images)
      if (contentToCopy.includes('data-emoji="true"')) {
        const sanitizedContent = DOMPurify.sanitize(contentToCopy);
        const parser = new DOMParser();
        const doc = parser.parseFromString(sanitizedContent, 'text/html');

        // Replace custom emoji <img> with :emoji_name:
        doc.querySelectorAll('img[data-emoji="true"]').forEach(img => {
          const alt = img.getAttribute('alt') || '';
          img.replaceWith(document.createTextNode(alt));
        });

        const plainText = doc.body.textContent || '';

        navigator.clipboard
          .writeText(plainText)
          .then(() => toast.success('Message copied to clipboard'))
          .catch(() => toast.error('Could not copy message'));
      }
    }
  };

  const handleSendToChannel = (): void => {
    try {
      void zero.mutate(
        mutators.messages.updateShowInChannel({
          messageId: message.messageId,
          showInChannel: true,
          childConversationId: uuidv4(),
          timestamp: Date.now(),
        }),
      );
    } catch {
      toast.error('Failed to send message to channel', {
        description: 'Please try again.',
        duration: 3000,
      });
      // console.error('Failed to send message to channel:', error);
    }
  };

  const handleForwardMessage = (): void => {
    setIsForwardModalOpen(true);
  };

  const handleMarkAsUnread = (): void => {
    try {
      if (context === 'thread') {
        // Prevent thread panel from marking as read on unmount
        setSkipMarkAsRead(true);
        void zero.mutate(
          mutators.conversation.markThreadUnreadFrom({
            conversationId: message.conversationId,
            messageId: message.messageId,
            participantId: crypto.randomUUID(),
            timestamp: Date.now(),
          }),
        );
      } else {
        // Prevent parent component from marking as read on unmount
        setSkipMarkAsRead(true);
        void zero.mutate(
          mutators.channel.markChannelUnreadFrom({
            channelId,
            messageId: message.messageId,
            conversationId: message.conversationId,
            timestamp: Date.now(),
          }),
        );
      }
      toast.success('Marked as unread');
    } catch (error) {
      logger.error(Event.FRONTEND_ERROR, {
        type: 'migrated_console_error',
        message: String('Failed to mark as unread:'),
        error: error,
      });
      toast.error('Failed to mark as unread. Please try again.');
      setSkipMarkAsRead(false);
    }
  };

  const finishEditing = (): void => {
    stopEditing(); // release global lock
  };

  // Image attachments for "Copy Image" action
  const imageAttachments = useMemo(
    () => (message.attachments ?? []).filter(att => isImageFile(att.mimetype)),
    [message.attachments],
  );

  const handleCopyImage = (): void => {
    const attachment = imageAttachments[0];
    if (!attachment) return;
    // Hand copyImage a thunk instead of awaiting the download first: the clipboard
    // write must be issued inside this click's task or the browser blocks it.
    // copyImage reports its own failure toast, including the underlying reason.
    void copyImage(() =>
      fetchFile(attachment.id, attachment.originalFilename, attachment.mimetype),
    );
  };

  const isUndecryptable = isUndecryptableMessage(message.content);
  const canModifyMessage = user?.id ? isMessageEditable(message, user.id) : false;
  // The slash command artifact wrapper is the persisted rendering contract. Keep deletion available,
  // but do not open this message in the generic editor, which would discard that wrapper.
  const canEditMessage =
    canModifyMessage &&
    !isUndecryptable &&
    !isSlashCommandArtifactMessage(message.content) &&
    !isSharedEntityMessage;
  const canDeleteMessage = canModifyMessage && !hasTicket && !isSharedEntityMessage;

  // Check if message has meaningful text content (not just attachments).
  // Memoized: this runs a full DOMParser parse — doing it per render meant
  // every hover re-render re-parsed the message (audit finding #7).
  const hasTextContent = useMemo(() => {
    if (!message?.content || isUndecryptableMessage(message.content)) return false;

    // Parse HTML and get text content
    const parser = new DOMParser();
    const doc = parser.parseFromString(message.content, 'text/html');
    const textContent = (doc.body.textContent || '').trim();

    const hasEmoji = doc.querySelectorAll('img[data-emoji="true"]').length > 0;

    // Consider it text content only if there's actual text
    return textContent.length > 0 || hasEmoji;
  }, [message?.content]);

  // Only show copy button if there's text content to copy
  const shouldShowCopyButton = hasTextContent;

  const isCurrentEditing = isEditingMessage(message.messageId);

  // Check for canvas link
  const msgContent = message?.content as string | undefined;
  const canvasIdMatch = msgContent?.match(/\/chat\/canvas\/([a-zA-Z0-9-]+)/);
  const canvasId = canvasIdMatch ? canvasIdMatch[1] : null;
  const recordingShare = useMemo(() => {
    if (!msgContent) return null;
    const recordingContent =
      message.msgType === MessageType.FORWARDED
        ? parseForwardedMessageXml(msgContent)?.content
        : msgContent;
    return recordingContent ? parseRecordingShareMessage(recordingContent) : null;
  }, [message.msgType, msgContent]);
  const shouldShowStandaloneLinkPreview =
    variant !== 'pinned' &&
    showLinkPreview &&
    !!previewResult &&
    !canvasId &&
    !recordingShare &&
    !(isMobile && message.senderId === user?.id) &&
    !isMessageDeleted;

  const shouldShowSendToChannel =
    context === 'thread' &&
    !message.showInChannel &&
    !isFirstInThread &&
    message.senderId === user?.id;

  // Check if this is a ticket activity message
  const isTicketActivity =
    message.msgType === MessageType.SYSTEM && metadata?.['isTicketActivity'] === true;
  // Check if this is a ticket creation message (system message with ticketId)
  const isTicketCreationMessage =
    message.msgType === MessageType.SYSTEM &&
    metadata?.['ticketId'] !== undefined &&
    !isTicketActivity;
  // The scheduled-call pill is attributed to the organizer, so like a ticket-creation
  // message it must NOT count as a system message — that is what gives it the sender's
  // avatar and a bold name header instead of the anonymous system treatment.
  const isScheduledCallPill =
    message.msgType === MessageType.SYSTEM && metadata?.['isScheduledCallPill'] === true;
  // Check if this is a system message (channel join, etc.) - not ticket activities or ticket creation
  const isSystemMessage =
    message.msgType === MessageType.SYSTEM &&
    !isTicketActivity &&
    !isTicketCreationMessage &&
    !isScheduledCallPill;

  // Only the first message of a channel conversation, sent by the current user, can start a
  // ticket (from the channel or its open thread), and only where the channel has boards.
  const canCreateTicketFromMessage =
    message.senderId === user?.id &&
    conversation?.initialMessageId === message.messageId &&
    !isSystemMessage &&
    !isMessageDeleted &&
    !hasTicket &&
    !conversation?.ticketId &&
    channelHasBoards &&
    channelScopeType === ChannelScopeType.DEFAULT;

  // Title and description of the new ticket, taken from the message. Computed only while the
  // create-ticket modal is open.
  const ticketOpening = useMemo(() => {
    if (!isCreateTicketModalOpen) return null;
    const body = new DOMParser().parseFromString(message.content ?? '', 'text/html').body;
    const title = discussionTitleOfBody(body);
    if (title) body.firstElementChild?.remove();
    return { title, description: body.textContent ?? '' };
  }, [isCreateTicketModalOpen, message.content]);

  // Check if this is a showInChannel message (thread reply shown in main channel)
  const isShowInChannel = message.showInChannel === true;

  // Check if this is a call message (system message with isCallMessage metadata)
  const isCallMessage = isSystemMessage && metadata?.['isCallMessage'] === true;

  const SHOW_IN_CHANNEL_REPLY_COUNT_CHECK = 1;

  // Access parent message through denormalized parent_message_md
  const parentMessage = conversation
    ? (getParentMessageFromConversation(conversation) ??
      (conversation as { parentMessage?: { content: string; conversationId?: string } })
        ?.parentMessage)
    : undefined;

  const threadPreviewText = parentMessage?.content
    ? createMessagePreview(parentMessage.content)
    : null;

  // For showInChannel messages, check if there are newer replies in the original thread
  // by checking if replyCount meets the minimum threshold
  const showViewNewerReplies =
    isShowInChannel && conversation?.replyCount === SHOW_IN_CHANNEL_REPLY_COUNT_CHECK;

  // Check if mark as unread should be shown
  const shouldShowMarkAsUnread =
    !isSystemMessage &&
    !isMessageDeleted &&
    !isTicketCreationMessage &&
    !isDeskChannelType(channel?.type) &&
    channel?.type !== ChannelType.SUPPORT &&
    (context === 'channel' || context === 'thread');

  const showSubscription =
    (!isSystemMessage || isTicketCreationMessage || isCallMessage) &&
    (!isMessageDeleted || context === 'channel') &&
    (context === 'thread' || (!!replies?.onOpenThread && !isShowInChannel));

  const shouldEnableMobileThreadOpen =
    isMobile &&
    (!isSystemMessage || isTicketCreationMessage || isCallMessage) &&
    !isShowInChannel &&
    (!isMessageDeleted || context === 'channel') &&
    !!replies?.onOpenThread;

  // Keyboard shortcuts for message actions are NOT registered here — they are
  // registered once per list by MessageHoverToolbar (useMessageHoverShortcuts)
  // and resolve this bubble's handlers via the hover-actions registry below.
  const handleCopyContent = (): void => {
    if (message?.content && !isUndecryptable) {
      copyHtmlToClipboard(message.content)
        .then(() => {
          toast.success('Message content copied to clipboard');
        })
        .catch(() => {
          toast.error('Could not copy content to clipboard');
        });
    }
  };

  // ===== Shared hover-toolbar registration (Slack-style overlay) =====
  // The toolbar itself is mounted ONCE per list (MessageHoverToolbar). Each
  // bubble only keeps its current per-message capabilities/handlers registered
  // (keyed by a per-instance id stamped on the root node as data-hover-key) so
  // the overlay can derive them at show time. Hover never sets state here.

  const hoverToolbarKey = useId();

  // Non-null while this message still has a pending entry, i.e. the server has
  // not confirmed it (in flight, or failed and awaiting retry/discard).
  const hasPendingCopy = usePendingByMessageId(message?.messageId ?? '') !== null;

  // Disabled (LLM)
  // const appliedThreadTypes = useMemo(
  //   () => parseThreadTypes(conversation?.threadType),
  //   [conversation?.threadType],
  // );
  // const setThreadTypes = useSetThreadTypes(conversation?.conversationId);
  // const { showThreadTags } = useShowThreadTags();
  // // The thread types this message was cited as evidence for. Composed onto afterTextContent
  // // rather than the header slot: the header only renders for the first message in a group,
  // // and the second and third messages of a burst are exactly the ones you need to see marked.
  // const messageTags =
  //   showThreadTags && context === 'thread' && !isSystemMessage && !isMessageDeleted ? (
  //     <MessageTags messageActs={message.messageActs} inspectedTag={inspectedTag} />
  //   ) : null;
  const intentCallSuggestion = useIntentCallSuggestion(message.messageId);
  const intentCallCard =
    showIntentSuggestion &&
    intentCallSuggestion &&
    message.senderId === user?.id &&
    intentCallSuggestion.detection.surface === context &&
    !isMessageDeleted ? (
      <IntentCallSuggestionCard
        suggestion={intentCallSuggestion}
        channelId={channelId}
        conversationId={messageConversationId}
      />
    ) : null;
  // A Claw agent's "approval required" reply to this user's message: approve this browser (setting
  // up a passkey first if they have none) and start it. Only from an agent (Spaces makes AGENT
  // users only for Claw principals): another app's message can't put a Claw prompt in front of
  // the user.
  const clawApproval =
    sender?.userType === UserType.AGENT ? clawApprovalFor(metadata, user?.id) : undefined;
  const clawApprovalButton = clawApproval ? (
    <ClawDeviceApproval
      label={clawApproval.passkey ? 'Approve and run' : 'Set up passkey and run'}
      doneText='Approved. The agent is picking up your message.'
      onApproved={() => startAfterApproval(clawApproval)}
    />
  ) : null;
  const textTrailer =
    // Disabled (LLM)
    // afterTextContent !== undefined || messageTags || intentCallCard ? (
    afterTextContent !== undefined || intentCallCard || clawApprovalButton ? (
      <>
        {afterTextContent}
        {/* Disabled (LLM) */}
        {/* {messageTags} */}
        {intentCallCard}
        {clawApprovalButton}
      </>
    ) : undefined;

  // A DM whose other participant is deactivated is an archive: no reactions, no
  // edits, no thread replies — hide the hover toolbar and the mobile actions
  // drawer entirely. The composer above is already replaced with a banner in
  // ConversationPanelV2, so this closes the remaining write paths from the row.
  const isDmReadOnly = useIsDmReadOnly(channelId);
  const canShowHoverToolbar =
    !isMobile &&
    !searchItemView &&
    variant !== 'pinned' &&
    !isMentionUserAddition &&
    !isTicketActivity &&
    !isCurrentEditing &&
    !isDmReadOnly;

  // No dependency array on purpose: re-registering is a cheap Map.set and this
  // keeps the registered handlers/capabilities in sync with the latest render.
  useEffect(() => {
    if (!canShowHoverToolbar) {
      unregisterMessageHoverActions(hoverToolbarKey);
      return;
    }

    const shareConversationId = conversation?.conversationId || message.conversationId;
    const actions: MessageHoverToolbarActions = {
      showEditAction: canEditMessage,
      // Capability flags + content-copy handler for the centralized hover
      // keyboard shortcuts (mirror the old per-bubble `enabled:` expressions).
      canEditMessage,
      isMessageDeleted,
      onCopyContent: handleCopyContent,
      messageId: message.messageId,
      conversationId: conversation?.conversationId || message.conversationId,
      ...(conversation && { conversation }),
      ...(conversation?.initialMessageId && {
        initialMessageId: conversation.initialMessageId,
      }),
      reactionsMd: message.reactions_md,
      onCopyLink,
      // Disabled (LLM)
      // // Channel rows only: inside a thread the panel header already carries this, and the
      // // tag is the thread's — one entry point per thread, not one per reply.
      // ...(showThreadTags &&
      //   context === 'channel' &&
      //   !isSystemMessage &&
      //   !isMessageDeleted &&
      //   conversation?.conversationId && {
      //     threadTags: {
      //       applied: appliedThreadTypes,
      //       onToggle: (name: string) => {
      //         void setThreadTypes(
      //           appliedThreadTypes.includes(name)
      //             ? appliedThreadTypes.filter(value => value !== name)
      //             : [...appliedThreadTypes, name],
      //         );
      //       },
      //     },
      //   }),
      ...(!isMessageDeleted && shouldShowCopyButton && { onCopyMessage: handleCopyMessage }),
      ...(!isMessageDeleted && { onEmojiPickerOpenChange: setIsEmojiPickerOpen }),
      ...(canCreateTicketFromMessage && { onCreateTicket: handleCreateTicket }),
      isChannelArchived: channel?.isArchived ?? false,
      placement: showAvatar === false ? 'continuation' : 'default',
      ...(context === 'thread' &&
        !isMessageDeleted &&
        isTicketThread &&
        !isFirstInThread &&
        !spawnedTicketMessageIds?.has(message.messageId) && {
          onCreateSubTicket: handleCreateSubTicket,
        }),
      ...((!isSystemMessage || isTicketCreationMessage) &&
        !isMessageDeleted && {
          onBookmark: handleToggleBookmark,
          isBookmarked,
        }),
      ...((!isSystemMessage || isTicketCreationMessage) &&
        !isMessageDeleted && {
          onRemindMeOption: handleReminderPresetSelect,
        }),
      ...(!isMessageDeleted &&
        (isCallMessage || !isSystemMessage) &&
        !isSharedEntityMessage && { onForwardMessage: handleForwardMessage }),
      // Offered only on a message that holds hidden (DLP) values; the share covers its thread.
      ...(!isMessageDeleted &&
        shareConversationId &&
        containsDlpToken(message.content) && {
          onShareHiddenValues: (): void => setIsShareHiddenValuesOpen(true),
          shareHiddenValuesConversationId: shareConversationId,
        }),
      isPinned: conversation?.pinned || false,
      ...(shouldShowSendToChannel && !isMessageDeleted && { onSendToChannel: handleSendToChannel }),
      ...(canEditMessage && { onEditMessage: handleEditMessage }),
      ...(canDeleteMessage && { onDeleteMessage: handleDeleteMessage }),
      ...(replies?.onOpenThread &&
        (!isSystemMessage || isTicketCreationMessage || isCallMessage) &&
        !isShowInChannel &&
        (!isMessageDeleted || context === 'channel') && {
          onReplyInThread: replies.onOpenThread,
        }),
      showSubscription,
      ...(!isSystemMessage &&
        !isMessageDeleted && {
          onInitiateCall: handleInitiateCall,
          isCallDisabled: hasActiveCallForConversation,
          onStartRecording: handleStartRecordingFromMessage,
          isRecordingDisabled: recordingStatus !== 'idle' && recordingStatus !== 'error',
        }),
      ...(conversation &&
        (!isSystemMessage || isTicketCreationMessage) &&
        !isMessageDeleted &&
        (context === 'channel' || (context === 'thread' && isFirstInThread)) && {
          onPinMessage: handlePinMessage,
        }),
      ...(!disableAskAI &&
        askAIAvailable &&
        ((conversation && (context === 'channel' || isFirstInThread)) || isCallMessage) &&
        (!isSystemMessage || isCallMessage) &&
        !isMessageDeleted && { onAskAI: handleAskAI }),
      ...(shouldShowMarkAsUnread ? { onMarkAsUnread: handleMarkAsUnread } : {}),
      ...(messageShortcuts.length > 0 &&
        !isSystemMessage &&
        !isMessageDeleted && {
          messageShortcuts,
          onRunShortcut: (shortcut: AppShortcutWithApp) => {
            const plainText =
              new DOMParser().parseFromString(stripDlpTokens(message.content ?? ''), 'text/html')
                .body.textContent ?? '';
            void appsService
              .executeShortcutAction(
                channelId,
                shortcut.commandName,
                conversation?.conversationId ?? null,
                plainText,
                message.messageId,
              )
              .catch(() => undefined);
          },
          onShowAllShortcuts: () => setShortcutModalOpen(true),
        }),
    };

    // Nothing in the hover toolbar works on a message the server has not
    // confirmed — reply, edit, ticket, pin, bookmark, forward and the rest all
    // target a row that does not exist yet. Registering nothing means the shared
    // overlay renders no toolbar at all (MessageHoverToolbar bails on an
    // unregistered key). Retry and discard live on the line under the bubble.
    if (hasPendingCopy) {
      unregisterMessageHoverActions(hoverToolbarKey);
      return;
    }

    registerMessageHoverActions(hoverToolbarKey, actions);
  });

  useEffect(() => {
    return () => unregisterMessageHoverActions(hoverToolbarKey);
  }, [hoverToolbarKey]);

  if (!message) return <></>;

  const handleMobileBubbleThreadOpen = (e?: React.MouseEvent<HTMLDivElement>): void => {
    if (!shouldEnableMobileThreadOpen || !replies?.onOpenThread) return;

    // Guard against synthetic click after cancelled touch interactions.
    if (!touchEndedInsideRef.current) return;
    touchEndedInsideRef.current = false;

    if (e?.target instanceof HTMLElement) {
      // Do not open thread when tapping interactive controls inside the bubble.
      const interactiveTarget = e.target.closest(
        'a, button, input, textarea, [role="button"], [data-prevent-thread]',
      );
      if (interactiveTarget && interactiveTarget !== e.currentTarget) {
        return;
      }
    }

    replies.onOpenThread(e);
  };

  // Render ticket activity message with special styling
  if (isTicketActivity) {
    return (
      <TicketActivityMessage
        message={message}
        isPrevActivity={isPrevActivity}
        isNextActivity={isNextActivity}
      />
    );
  }

  return (
    <div
      ref={el => {
        // Assign to both refs
        containerRef.current = el;
        // (observerRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }}
      data-testid={`chat-message-${message.messageId}`}
      data-show-avatar={showAvatar}
      data-message-id={message.messageId}
      data-first-in-thread={(context === 'thread' && isFirstInThread) || undefined}
      data-hover-key={hoverToolbarKey}
      className={cn(
        isMobile && 'no-select-mobile',
        'group/bubble relative transition-colors duration-200 ease-in-out',
        // Row highlight driven by the shared MessageHoverToolbar, which stamps
        // `data-hovered` on the [data-message-id] root. Applied at the root so
        // every sub-layout (message, link/canvas previews, reply layout) is
        // covered uniformly and stays in sync with the toolbar.
        'data-hovered:bg-muted/50',
        // Keyboard navigation adds an outline on top of the same tint, so a
        // selected row and a hovered row can be on screen together and stay
        // distinct. The outline is drawn by an ::after overlay rather than a
        // ring on the root: an inset ring paints on the root's own background
        // layer, which rows that bring their own backgrounds — pinned (plus
        // its status bar), bookmarked, system — then cover. The overlay is the
        // row's last child, so it sits above them; z-10 clears descendants
        // that raise themselves, and pointer-events-none keeps clicks and
        // hover actions reaching the message underneath.
        'data-keyboard-selected:bg-muted/50',
        'data-keyboard-selected:after:pointer-events-none data-keyboard-selected:after:absolute',
        'data-keyboard-selected:after:inset-0 data-keyboard-selected:after:z-10',
        'data-keyboard-selected:after:rounded-sm data-keyboard-selected:after:ring-2',
        'data-keyboard-selected:after:ring-inset data-keyboard-selected:after:ring-primary',
      )}
      style={
        isMobile
          ? {
              touchAction: 'pan-y',
              userSelect: 'none',
              WebkitUserSelect: 'none',
              WebkitTouchCallout: 'none',
            }
          : { touchAction: 'pan-y' }
      }
      onContextMenu={e => {
        if (!isMobile) return;

        e.preventDefault();
        e.stopPropagation();

        if (pressTimerRef.current) {
          clearTimeout(pressTimerRef.current);
          pressTimerRef.current = null;
        }

        handleActionsDrawerOpenChange(true);
      }}
      onTouchStart={e => {
        if (isMobile) {
          // Skip long-press when touch is inside a modal/preview overlay
          const target = e.target;
          if (
            target instanceof HTMLElement &&
            (target.closest('[data-prevent-drawer="true"]') ||
              !containerRef.current?.contains(target))
          ) {
            return;
          }

          isScrollingRef.current = false;

          pressTimerRef.current = setTimeout(() => {
            if (!isScrollingRef.current) {
              handleActionsDrawerOpenChange(true);
              isScrollingRef.current = false;
            }
          }, 600);
        }
      }}
      onTouchMove={() => {
        if (isMobile) {
          isScrollingRef.current = true;
          if (pressTimerRef.current) {
            clearTimeout(pressTimerRef.current);
            pressTimerRef.current = null;
          }
        }
      }}
      onTouchEnd={() => {
        if (isMobile) {
          touchEndedInsideRef.current = true;
        }
        if (pressTimerRef.current) {
          clearTimeout(pressTimerRef.current);
          pressTimerRef.current = null;
        }
      }}
      onTouchCancel={() => {
        // Cancelled touch (scroll/swipe) — reset so onClick won't open the thread
        touchEndedInsideRef.current = false;
        if (pressTimerRef.current) {
          clearTimeout(pressTimerRef.current);
          pressTimerRef.current = null;
        }
      }}
      onMouseEnter={() => {
        // Ref write only — no setState. Keeps the shortcut `when` predicates
        // working in containers that do not mount the shared overlay.
        if (!isMobile) {
          hoveredMessage.current = {
            messageId: message.messageId,
            conversationId: conversation?.conversationId || message.conversationId,
          };
        }
      }}
      onMouseLeave={() => {
        if (hoveredMessage.current?.messageId === message.messageId) {
          hoveredMessage.current = null;
        }
      }}
    >
      {isCurrentEditing ? (
        <ChatInput
          autoFocus='end' // eslint-disable-line jsx-a11y/no-autofocus
          channelId={channelId}
          conversation={conversation}
          messageId={message.messageId}
          initialContent={
            message.msgType === MessageType.FORWARDED
              ? (parseForwardedMessageXml(message.content)?.optionalText ?? '')
              : message.content
          }
          placeholder='Edit message…'
          className='ml-12'
          showTypingIndicator={false}
          onEditComplete={finishEditing}
          onCancel={finishEditing}
          isForwardedContent={message.msgType === MessageType.FORWARDED}
        />
      ) : (
        <>
          <MessageBubble
            message={message}
            showAvatar={showAvatar}
            isPinned={conversation?.pinned || false}
            isBookmarked={isBookmarked}
            isReminderSet={isReminderSet}
            reminderDueInLabel={reminderDueInLabel}
            variant={variant}
            isHighlighted={isHighlighted}
            channelId={channelId}
            context={context}
            channelScopeType={channelScopeType}
            isFirstInThread={isFirstInThread}
            showLinkPreview={false}
            callLinkCardShown={shouldShowStandaloneLinkPreview}
            searchItemView={searchItemView}
            {...(onUserClick && { onUserClick })}
            {...(allThreadAttachments && { allThreadAttachments })}
            {...(textTrailer !== undefined && { afterTextContent: textTrailer })}
            // Disabled (LLM)
            // {...(context === 'channel' &&
            //   !isSystemMessage &&
            //   !isMessageDeleted && {
            //     headerContent: (
            //       <ThreadTags
            //         conversationId={conversation?.conversationId}
            //         threadType={conversation?.threadType}
            //         canEdit
            //       />
            //     ),
            //   })}
            {...(conversation && { conversation: conversation })}
            {...(shouldEnableMobileThreadOpen && {
              onClick: handleMobileBubbleThreadOpen,
            })}
            {...((isShowInChannel || conversation?.initialMessageId === message.messageId) &&
              parentMessage &&
              threadPreviewText &&
              parentMessage.conversationId && {
                threadInfo: {
                  preview: threadPreviewText,
                  conversationId: parentMessage.conversationId,
                  ...((parentMessage as { channelId?: string }).channelId && {
                    channelId: (parentMessage as { channelId?: string }).channelId,
                  }),
                  anchorType: resolveConversationAnchorType(
                    parentMessage as { anchorType?: ConversationAnchorType },
                  ),
                },
              })}
          />

          {/* Desktop hover actions are rendered by the shared MessageHoverToolbar
              overlay mounted at the list-container level (see
              messageHoverActionsRegistry registration above). Message shortcuts
              are surfaced through that same registration. */}
          {/* Message Shortcut Picker Modal */}
          {shortcutModalOpen && messageShortcuts.length > 0 && (
            <ShortcutPickerModal
              open={shortcutModalOpen}
              onClose={() => setShortcutModalOpen(false)}
              channelId={channelId}
              conversationId={conversation?.conversationId ?? null}
              message={
                !isSystemMessage
                  ? {
                      text:
                        new DOMParser().parseFromString(
                          stripDlpTokens(message.content ?? ''),
                          'text/html',
                        ).body.textContent ?? '',
                      senderName: sender?.name ?? '',
                      messageId: message.messageId,
                    }
                  : undefined
              }
              shortcuts={messageShortcuts}
            />
          )}
          {/* Mobile Actions Drawer */}
          {isMobile && !searchItemView && isActionsDrawerOpen && !isDmReadOnly && (
            <MessageActionsDrawer
              open
              onOpenChange={handleActionsDrawerOpenChange}
              messageId={message.messageId}
              conversationId={conversation?.conversationId || message.conversationId}
              {...(conversation?.initialMessageId && {
                initialMessageId: conversation.initialMessageId,
              })}
              {...(conversation && { conversation })}
              reactionsMd={message.reactions_md}
              {...(canCreateTicketFromMessage && { onCreateTicket: handleCreateTicket })}
              showEditAction={canEditMessage}
              isPinned={conversation?.pinned || false}
              onCopyLink={onCopyLink}
              {...(!isMessageDeleted &&
                shouldShowCopyButton && { onCopyMessage: handleCopyMessage })}
              {...((!isSystemMessage || isTicketCreationMessage) &&
                !isMessageDeleted && {
                  onBookmark: handleToggleBookmark,
                  isBookmarked,
                })}
              {...((!isSystemMessage || isTicketCreationMessage) &&
                !isMessageDeleted && { onRemindMe: handleOpenReminderOptions })}
              {...(!isMessageDeleted &&
                (isCallMessage || !isSystemMessage) &&
                !isSharedEntityMessage && { onForwardMessage: handleForwardMessage })}
              {...(shouldShowSendToChannel &&
                !isMessageDeleted && { onSendToChannel: handleSendToChannel })}
              {...(canEditMessage && { onEditMessage: handleEditMessage })}
              {...(canDeleteMessage && { onDeleteMessage: handleDeleteMessage })}
              {...(canEditMessage && !hasTicket && { onEditInCanvas: handleEditInCanvas })}
              {...(replies &&
                (!isSystemMessage || isTicketCreationMessage || isCallMessage) &&
                !isShowInChannel &&
                (!isMessageDeleted || context === 'channel') && {
                  onReplyInThread: (e?: React.MouseEvent) => {
                    if (pressTimerRef.current) {
                      clearTimeout(pressTimerRef.current);
                      pressTimerRef.current = null;
                    }
                    replies?.onOpenThread?.(e);
                  },
                })}
              showSubscription={showSubscription}
              {...(!isSystemMessage &&
                !isMessageDeleted && {
                  onInitiateCall: handleInitiateCall,
                  isCallDisabled: hasActiveCallForConversation,
                  onStartRecording: handleStartRecordingFromMessage,
                  isRecordingDisabled: recordingStatus !== 'idle' && recordingStatus !== 'error',
                })}
              {...(conversation &&
                (!isSystemMessage || isTicketCreationMessage) &&
                !isMessageDeleted &&
                (context === 'channel' || (context === 'thread' && isFirstInThread)) && {
                  onPinMessage: handlePinMessage,
                })}
              {...(!disableAskAI &&
                askAIAvailable &&
                ((conversation && (context === 'channel' || isFirstInThread)) || isCallMessage) &&
                (!isSystemMessage || isCallMessage) &&
                !isMessageDeleted && { onAskAI: handleAskAI })}
              {...(shouldShowMarkAsUnread ? { onMarkAsUnread: handleMarkAsUnread } : {})}
              isChannelArchived={channel?.isArchived ?? false}
              {...(imageAttachments.length > 0 &&
                !isMessageDeleted && { onCopyImage: handleCopyImage })}
            />
          )}
        </>
      )}

      {shouldShowStandaloneLinkPreview && (
        <div
          className={cn(
            'pr-3 max-w-full ml-14 transition-colors rounded-r',
            previewResult.type !== 'call_preview' &&
              'pl-4 border-l-4 border-l-gray-300 dark:border-l-gray-600',
            message.senderId === user?.id && 'max-[500px]:mb-5',
            'group-data-hovered/bubble:bg-accent/50',
          )}
        >
          {previewResult.type === 'message_preview' ? (
            <InternalMessagePreview
              metadata={{
                type: 'internal_message',
                ...previewResult.data,
              }}
              onClose={() => setShowLinkPreview(false)}
            />
          ) : previewResult.type === 'call_preview' ? (
            <CallLinkPreview
              metadata={previewResult.data}
              onClose={() => setShowLinkPreview(false)}
            />
          ) : (
            <LinkPreview metadata={previewResult.data} onClose={() => setShowLinkPreview(false)} />
          )}
        </div>
      )}
      {variant !== 'pinned' && canvasId && showCanvasPreview && (
        <div
          className={cn(
            'pr-3 max-w-full pl-4 ml-14 transition-colors rounded-r border-l-4 border-l-gray-300 dark:border-l-gray-600',
            message.senderId === user?.id && 'max-[500px]:mb-5',
            'group-data-hovered/bubble:bg-accent/50',
          )}
        >
          <CanvasPreview canvasId={canvasId} onClose={() => setShowCanvasPreview(false)} />
        </div>
      )}
      {replies && (
        <ReplyLayoutV2
          replies={
            conversation
              ? {
                  ...replies,
                  conversation,
                }
              : replies
          }
          draft={draft}
          {...(!!hasDraftAttachments && { hasDraftAttachments })}
          isThreadOpen={isThreadOpen}
          isMe={message.senderId === user?.id}
          showInChannel={message.showInChannel}
          isCallMessage={isCallMessage}
          showViewNewerReplies={showViewNewerReplies}
          {...(parentMessage?.conversationId && {
            parentConversationId: parentMessage.conversationId,
          })}
          messageId={message.messageId}
        />
      )}

      {conversation?.callId && context === 'channel' && <CallLayout callId={conversation.callId} />}

      {isCreateTicketModalOpen && conversation && channel?.projectId && (
        <CreateTicketModal
          isOpen
          onClose={() => setIsCreateTicketModalOpen(false)}
          channelId={channelId}
          projectId={channel.projectId}
          trackSource='chat_message'
          initialTitle={ticketOpening?.title ?? ''}
          initialDescription={ticketOpening?.description ?? ''}
          sourceMessageId={message.messageId}
          sourceConversation={conversation}
          onTicketCreated={handleTicketCreated}
        />
      )}

      {/* SubTicket Modal for ticket threads */}
      {conversation && context === 'thread' && isTicketThread && isSubTicketModalOpen && (
        <SubTicketModal
          isOpen
          onClose={() => setIsSubTicketModalOpen(false)}
          ticketId={threadTicketId}
          conversationId={conversation.conversationId}
          sourceMessageId={message.messageId}
          trackSource='chat_message'
        />
      )}

      {isReminderOptionsOpen && (
        <Dialog
          open={isReminderOptionsOpen}
          onOpenChange={setIsReminderOptionsOpen}
          title='Remind me'
          description='Choose when to be reminded about this message'
        >
          <div className='p-6 space-y-2'>
            <h2 className='text-lg font-semibold text-foreground mb-3'>Remind me</h2>
            {MESSAGE_REMINDER_MENU_OPTIONS.map(option => (
              <Button
                key={option.option}
                variant='ghost'
                className='w-full justify-start'
                onClick={e => handleReminderPresetSelect(option.option, e)}
                data-track-category='CHAT_BUBBLE'
                data-track-name='SELECT_REMINDER_PRESET'
              >
                {option.label}
              </Button>
            ))}
          </div>
        </Dialog>
      )}

      {isCustomReminderModalOpen && (
        <Dialog
          open={isCustomReminderModalOpen}
          onOpenChange={setIsCustomReminderModalOpen}
          title='Reminder'
          description='Set a reminder for this message'
        >
          <div className='p-6 space-y-4'>
            <div className='flex items-center justify-between'>
              <h3 className='text-lg font-semibold text-foreground'>Reminder</h3>
              <button
                type='button'
                className='rounded-sm opacity-70 transition-opacity hover:opacity-100'
                onClick={() => setIsCustomReminderModalOpen(false)}
                data-track-category='CHAT_BUBBLE'
                data-track-name='Close_Custom_Reminder_Modal'
                data-track-metadata={JSON.stringify({ messageId: message.messageId })}
              >
                <X className='h-4 w-4' />
                <span className='sr-only'>Close</span>
              </button>
            </div>
            <div className='space-y-2'>
              <label
                htmlFor={customReminderDatePickerId}
                className='block text-sm font-medium text-foreground'
              >
                When
              </label>
              <DatePicker
                id={customReminderDatePickerId}
                selectedDate={customReminderDate}
                onSelect={setCustomReminderDate}
                placeholder='Select date'
                minDate={new Date(new Date().setHours(0, 0, 0, 0))}
                inputClassName='w-full h-9!'
                showClearButton={false}
              />
            </div>

            <div className='space-y-2'>
              <label
                htmlFor={customReminderTimeSelectId}
                className='block text-sm font-medium text-foreground'
              >
                Time
              </label>
              <Select
                value={customReminderTime}
                onValueChange={value => setCustomReminderTime(value)}
              >
                <SelectTrigger id={customReminderTimeSelectId} className='w-full'>
                  <SelectValue placeholder='Select time' />
                </SelectTrigger>
                <SelectContent showScrollButtons={false}>
                  {REMINDER_TIME_OPTIONS.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className='flex justify-end gap-2 pt-2'>
              <Button
                variant='outline'
                onClick={() => setIsCustomReminderModalOpen(false)}
                data-track-category='CHAT_BUBBLE'
                data-track-name='CANCEL_CUSTOM_REMINDER'
              >
                Cancel
              </Button>
              <Button
                onClick={handleSaveCustomReminder}
                data-track-category='CHAT_BUBBLE'
                data-track-name='SAVE_CUSTOM_REMINDER'
                disabled={!customReminderDate}
              >
                Save
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {showDeleteConfirm && (
        <Dialog
          open={showDeleteConfirm}
          onOpenChange={setShowDeleteConfirm}
          title='Delete message'
          description='Are you sure you want to delete this message?'
        >
          <div>
            {/* Header with title and close button */}
            <div className='flex items-center justify-between px-6 pt-6 pb-4 border-b border-border'>
              <h2 className='text-lg font-semibold text-foreground'>Delete message</h2>
              <button
                className='rounded-sm text-foreground opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-hidden focus:ring-2 focus:ring-ring/40 focus:ring-offset-2 disabled:pointer-events-none'
                onClick={() => setShowDeleteConfirm(false)}
                data-track-category='CHAT_BUBBLE'
                data-track-name='CLOSE_DELETE_CONFIRM_DIALOG'
                data-track-metadata={JSON.stringify({ messageId: message?.messageId })}
              >
                <X className='h-4 w-4' />
                <span className='sr-only'>Close</span>
              </button>
            </div>

            <div className='px-6 py-4 space-y-4'>
              <p className='text-sm text-foreground'>
                Are you sure you want to delete this message? This cannot be undone.
              </p>

              {/* Message Preview */}
              <div className='bg-muted rounded-md p-3 border border-border'>
                <div className='flex gap-3'>
                  <div className='shrink-0'>
                    <Avatar userId={message.senderId} size='md' />
                  </div>

                  <div className='flex-1 min-w-0'>
                    <div className='flex items-baseline gap-2 mb-1'>
                      <h4 className='text-sm font-semibold text-foreground'>
                        {sender?.name || 'User'}
                      </h4>
                      <span className='text-xs text-muted-foreground'>
                        {formatRelativeTimestamp(message.createdAt)}
                      </span>
                    </div>
                    {/* Handle forwarded message preview */}
                    {message.msgType === MessageType.FORWARDED ? (
                      (() => {
                        const forwardedData = parseForwardedMessageXml(message.content);
                        return forwardedData ? (
                          <div className='flex flex-col gap-2 overflow-auto max-h-[350px]'>
                            {forwardedData.optionalText && (
                              <div
                                className={`text-foreground ${getEmojiFontSizeClass(forwardedData.optionalText)}`}
                              >
                                <RenderMessageWithHTML message={forwardedData.optionalText} />
                              </div>
                            )}
                            <div className='border-l-4 border-border pl-3'>
                              <div className='flex items-center gap-2 mb-1'>
                                <span className='text-xs font-medium text-foreground'>
                                  {forwardedData.originalSenderName}
                                </span>
                                {forwardedData.originalCreatedAt && (
                                  <span className='text-xs text-muted-foreground'>
                                    {formatRelativeTimestamp(forwardedData.originalCreatedAt)}
                                  </span>
                                )}
                              </div>
                              <div
                                className={`text-muted-foreground ${getEmojiFontSizeClass(forwardedData.content)}`}
                              >
                                <RenderMessageWithHTML message={forwardedData.content} />
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div
                            className={`text-foreground overflow-auto max-h-[350px] ${getEmojiFontSizeClass(message.content)}`}
                          >
                            <RenderMessageWithHTML message={message.content} />
                          </div>
                        );
                      })()
                    ) : (
                      <div
                        className={`text-foreground overflow-auto max-h-[350px] ${getEmojiFontSizeClass(message.content)}`}
                      >
                        <RenderMessageWithHTML message={message.content} />
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className='flex justify-end gap-3 pt-2'>
                <Button
                  variant='secondary'
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={isDeleting}
                  data-track-category='CHAT_BUBBLE'
                  data-track-name='CANCEL_DELETE_CONFIRM_DIALOG'
                  data-track-metadata={JSON.stringify({ messageId: message?.messageId })}
                >
                  Cancel
                </Button>
                <Button
                  variant='destructive'
                  onClick={() => {
                    void handleConfirmDelete();
                  }}
                  loading={isDeleting}
                  disabled={isDeleting}
                  data-testid='confirm-delete-message'
                  data-track-category='CHAT_BUBBLE'
                  data-track-name='CONFIRM_DELETE_MESSAGE'
                  data-track-metadata={JSON.stringify({ messageId: message?.messageId })}
                >
                  {isDeleting ? 'Deleting...' : 'Delete'}
                </Button>
              </div>
            </div>
          </div>
        </Dialog>
      )}

      {isForwardModalOpen && (
        <Dialog
          open={isForwardModalOpen}
          onOpenChange={setIsForwardModalOpen}
          onOpenAutoFocus={event => event.preventDefault()}
        >
          <ForwardMessageForm
            message={message}
            channelId={channelId}
            channelScopeType={channelScopeType}
            onCancel={() => setIsForwardModalOpen(false)}
            onSuccess={() => setIsForwardModalOpen(false)}
          />
        </Dialog>
      )}

      {isShareHiddenValuesOpen && (conversation?.conversationId || message.conversationId) && (
        <ShareHiddenValuesDialog
          conversationId={conversation?.conversationId || message.conversationId}
          open={isShareHiddenValuesOpen}
          onOpenChange={setIsShareHiddenValuesOpen}
        />
      )}

      {showParticipantsModal && (
        <CallParticipantsSelectionModal
          isOpen
          onClose={() => setShowParticipantsModal(false)}
          channelId={channelId}
          conversationId={messageConversationId}
        />
      )}
    </div>
  );
};
