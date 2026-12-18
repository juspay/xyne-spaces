import { memo, useCallback, useMemo, type ReactElement, type Ref } from 'react';
import {
  Pressable,
  Text,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type PressableStateCallbackType,
} from 'react-native';
import { BookmarkEntityType, ChannelScopeType, MessageType, type User } from '@xyne/shared';
import { getStatus, type PendingMessage } from '@xyne/shared/messages';

import { PaintPreviewText } from '@/src/features/chat/v2/components/chat/chat-paint-row-lite';
import { PaintTimeLabel } from '@/src/features/chat/v2/components/chat/paint-time-label';
import { ChatRenderProvider } from '@/src/features/chat/v2/components/chat/message-row';
import {
  ConversationComposer,
  useConversationComposer,
  type ConversationItem,
} from '@/src/features/chat/v2/components/conversation-composer';
import type { LongMessagePresentation } from '@/src/features/chat/v2/components/conversation-composer/long-message-presentation';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';
import { useUserBookmarks } from '@/src/hooks/useUserBookmarks';
import { activeAttachmentsOf, DELETED_ATTACHMENT_PLACEHOLDER } from '@/src/utils/activeAttachments';
import { isFlowJsonHtml } from '@/src/utils/flowJsonMarkdown';

import {
  BODY_GUARD_LINE_HEIGHT,
  CARD_UNDER_HEADER_STYLE,
  CODE_FRAME_FONT_SIZE,
  CODE_FRAME_RADIUS,
  COLLAPSE_FADE_HEIGHT,
  CONTENT_INNER_MARGIN,
  CONTINUATION_TOP_OFFSET,
  getMessageRowStyle,
  MESSAGE_AVATAR_COLUMN_STYLE,
  MESSAGE_AVATAR_SIZE,
  MESSAGE_BODY_LINE_HEIGHT,
  MESSAGE_CARD_FRAME_PADDING,
  MESSAGE_EXTRAS_GAP,
  MESSAGE_GAP,
  MESSAGE_HEADER_CLASS,
  MESSAGE_HEADER_GAP,
  MESSAGE_HEADER_STYLE,
  MESSAGE_META_TEXT_CLASS,
  MESSAGE_NAME_TEXT_CLASS,
  MESSAGE_ROW_STYLE,
  MESSAGE_SELF_NAME_TEXT_CLASS,
  READ_MORE_TEXT_STYLE,
} from '../constants/message-rows';
import {
  THREAD_HOOK_RADIUS,
  THREAD_HOOK_TOP_GAP,
  THREAD_STRIP_HEIGHT,
} from '../constants/conversation';
import { LONG_PRESS_DELAY_MS, PRESSED_OPACITY } from '../constants/interaction';
import { useOpenSenderProfile } from '../hooks/use-open-sender-profile';
import { useSenderIsAgent } from '../hooks/use-sender-is-agent';
import type { AgentPlan } from '../model/agent-plan';
import { bodyEndsWithGuardLine } from '../model/body-end-guard';
import { bodyPartsOf, chipsLink } from '../model/code-block';
import { collapseOf } from '../model/collapse';
import { lowerMeridiem } from '../model/message-time';
import { parsePullRequestUrl } from '../model/pull-request';
import { AgentPlanCard } from './cards/agent-plan-card';
import { AgentTag } from './agent-tag';
import { ConversationMarkdownBody } from './cards/code-frame';
import {
  useConversationBodyWidth,
  useConversationPalette,
  useConversationRenderTokens,
} from './conversation-palette';
import { LinkCard } from './cards/link-card';
import { MessageAttachments } from './cards/message-attachments';
import { MessageAvatar } from './message-avatar';
import { PullRequestCard } from './cards/pull-request-card';
import { ReactionChips } from './reaction-chips';
import { SendFailedNote } from './send-failed-note';
import { SmartLinkHoldContext } from './cards/smart-link';
import { ThreadStrip } from './thread-strip';
import { TicketCard } from './cards/ticket-card';

// A continuation has no top padding of its own and pulls up under the row above.
const CONTINUATION_ROW_STYLE = {
  ...MESSAGE_ROW_STYLE,
  paddingTop: 0,
  marginTop: CONTINUATION_TOP_OFFSET,
} as const;
const CONTINUATION_ROW_PRESSED_STYLE = {
  ...CONTINUATION_ROW_STYLE,
  opacity: PRESSED_OPACITY,
} as const;

const EXTRAS_GAP_STYLE = { marginTop: MESSAGE_EXTRAS_GAP } as const;

const THREAD_HOOK_STYLE = {
  marginTop: THREAD_HOOK_TOP_GAP,
  marginBottom: THREAD_STRIP_HEIGHT / 2,
  marginLeft: MESSAGE_AVATAR_SIZE / 2,
  width: MESSAGE_AVATAR_SIZE / 2 + MESSAGE_GAP,
  borderBottomLeftRadius: THREAD_HOOK_RADIUS,
} as const;

// A continuation has no header, so its marks sit level with the first line beside the words.
const MARKS_STYLE = { columnGap: MESSAGE_HEADER_GAP } as const;
const MARKS_ON_LINE_STYLE = { ...MARKS_STYLE, height: MESSAGE_BODY_LINE_HEIGHT } as const;

const ACTIVATE_ACTION: AccessibilityActionInfo = { name: 'activate' };
const LONG_PRESS_ACTION: AccessibilityActionInfo = { name: 'longpress' };

const getContinuationRowStyle = ({
  pressed,
}: PressableStateCallbackType): typeof CONTINUATION_ROW_STYLE =>
  pressed ? CONTINUATION_ROW_PRESSED_STYLE : CONTINUATION_ROW_STYLE;

type FlatMessageProps = {
  paintRow: ChatPaintRow;
  conversation: ConversationItem;
  currentUser: User | undefined;
  channelType?: ChannelScopeType | undefined;
  isContentExpanded: boolean;
  onContentExpanded: (conversationId: string) => void;
  /** Draws the shared rich body; otherwise the lite paint text, as the classic rows do before promotion. */
  isRich: boolean;
  allowMediaHydration: boolean;
  /** Emoji hydration for the rich body, reactions and files. */
  allowInlineEmojiHydration: boolean;
  /** Emoji hydration for the lite paint text. */
  hydrateInlineEmoji: boolean;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  /** Shows the thread strip and the hook that joins it to the avatar. */
  onThreadPress?: (() => void) | undefined;
  /** Makes the ticket card its own tap target (the thread's parent ticket); otherwise the row's tap opens it. */
  onTicketPress?: (() => void) | undefined;
  /**
   * The lone agent plan the message carries, drawn as its card in place of the
   * words. The row parses it once (see `useRowFlow`), so this never parses.
   */
  plan?: AgentPlan | null | undefined;
  /**
   * The message's entry in the pending-send store, null once sent. The row
   * reads the store once and hands it down, so its parts never subscribe.
   */
  pending: PendingMessage | null;
  /** Joins the block above: no avatar or header, words close under the last element. */
  isContinuation?: boolean | undefined;
  /**
   * Drawn on its own, as the hold menu's lifted copy: a continuation keeps the
   * full top padding, since there is no row above it to pull up under.
   */
  isLifted?: boolean | undefined;
  /** The row's pressable, so the hold menu can measure where to lift it from. */
  rowRef?: Ref<View> | undefined;
  /** Screen-reader stand-ins for gestures the row offers (its swipes). */
  accessibilityActions?: readonly AccessibilityActionInfo[] | undefined;
  onAccessibilityAction?: ((event: AccessibilityActionEvent) => void) | undefined;
};

/** Everything that shapes the message, without its handlers: what the hold menu's still copy takes. */
export type FlatMessageContentProps = Omit<
  FlatMessageProps,
  | 'onPress'
  | 'onLongPress'
  | 'onThreadPress'
  | 'onTicketPress'
  | 'rowRef'
  | 'accessibilityActions'
  | 'onAccessibilityAction'
>;

/**
 * A message as a flat block: avatar left, name and time on a header line, the
 * words below, and any reactions, files or thread under the words.
 *
 * The words, mentions, forwards, link previews and media are the shared v2
 * parts, mounted inside the same composer root the bubble uses; only the
 * arrangement around them is new.
 */
export const FlatMessage = memo(function FlatMessage(props: FlatMessageProps): ReactElement {
  // Shared by every row (cached on the list's tokens); provided per row
  // because the list's own provider sits between the screen and its rows.
  const tokens = useConversationRenderTokens();

  return (
    <ChatRenderProvider value={tokens}>
      <ConversationComposer.Root
        item={props.conversation}
        currentUser={props.currentUser}
        allowMediaHydration={props.allowMediaHydration}
        allowInlineEmojiHydration={props.allowInlineEmojiHydration}
        isContentExpanded={props.isContentExpanded}
        onContentExpanded={props.onContentExpanded}
        paintRow={props.paintRow}
        {...(props.channelType !== undefined ? { channelType: props.channelType } : {})}
      >
        <FlatMessageLayout {...props} />
      </ConversationComposer.Root>
    </ChatRenderProvider>
  );
});

function FlatMessageLayout({
  paintRow,
  conversation,
  currentUser,
  isContentExpanded,
  onContentExpanded,
  isRich,
  allowInlineEmojiHydration,
  hydrateInlineEmoji,
  onPress,
  onLongPress,
  onThreadPress,
  onTicketPress,
  plan = null,
  pending,
  isContinuation = false,
  isLifted = false,
  rowRef,
  accessibilityActions,
  onAccessibilityAction,
}: FlatMessageProps): ReactElement {
  const { summary, forwarded, parentMessage, shouldIgnoreBubblePress } = useConversationComposer();
  const sender = paintRow.senderPaintModel;
  const handleNamePress = useOpenSenderProfile({
    userId: sender.senderId,
    displayName: sender.displayName,
  });
  const isSelf = sender.isCurrentUser || paintRow.rowKind === 'CURRENT_USER';
  const isDeleted = !!summary?.isDeleted || !!paintRow.isDeleted;
  const replyCount = parentMessage ? 0 : (paintRow.replyPreview?.count ?? paintRow.replyCount);
  const showThread = !!onThreadPress && replyCount > 0 && !isDeleted;
  const hasWords = paintRow.body.markdown.trim().length > 0;
  // "(edited)" sits under the words when there are any; otherwise it stays beside the time.
  const editedUnderWords = hasWords && !plan;
  const isForward = summary?.msgType === MessageType.FORWARDED;
  // A Flow message's fold shows its markdown and its unfolded card the Flow
  // renderer, so it keeps the shared body throughout, as `Content` reads it.
  const flowHtml = isForward ? (forwarded?.optionalText ?? '') : (summary?.content ?? '');
  const hasFlowJson = useMemo(
    () => flowHtml.includes('data-flow-json') && isFlowJsonHtml(flowHtml),
    [flowHtml],
  );
  // Chips are drawn only through the conversation's body (not a Flow card's) and only
  // from the paint body (a forward's words are its note), as `ConversationMarkdownBody` reads it.
  const drawsChips = !hasFlowJson && !isForward;
  const bodyParts = bodyPartsOf(paintRow, drawsChips);
  const hasCode = bodyParts.some(part => part.kind === 'code');
  const hasSmartLinks = bodyParts.some(part => part.kind === 'links');
  // The lite text has no code frames or chips, so such a body is drawn rich
  // from the start and keeps its look when the row is promoted.
  const drawsRich = isRich || hasCode || hasSmartLinks;
  // A link the words draw as a chip has no card under them to repeat it.
  const linkPreview =
    paintRow.linkPreview && !chipsLink(bodyParts, paintRow.linkPreview.url)
      ? paintRow.linkPreview
      : null;
  // The rich body's invisible end line (after a list) is pulled back up, so
  // the extras sit as close under it as under a plain paragraph.
  const guardLift = useMemo(
    () => (drawsRich && bodyEndsWithGuardLine(paintRow.body.markdown) ? BODY_GUARD_LINE_HEIGHT : 0),
    [drawsRich, paintRow.body.markdown],
  );
  const isAgent = useSenderIsAgent(sender.senderId);
  const hasReactions = (paintRow.reactionPreview?.reactions.length ?? 0) > 0;
  const bodyWidth = useConversationBodyWidth();
  const { readMore, rowBackground, surface, codeBlock } = useConversationPalette();
  // Figma Widgets "Code / Block" for the code the conversation does not frame itself
  // (a Flow card's, a block in a list or quote): the shared block's border as the frame.
  const framedCodeBlock = useMemo<typeof codeBlock>(
    () => ({
      ...codeBlock,
      fontSize: CODE_FRAME_FONT_SIZE,
      borderColor: surface,
      borderWidth: MESSAGE_CARD_FRAME_PADDING,
      borderRadius: CODE_FRAME_RADIUS,
    }),
    [codeBlock, surface],
  );
  const pullRequest = useMemo(
    () => (linkPreview ? parsePullRequestUrl(linkPreview.url) : null),
    [linkPreview],
  );
  const presentation = useMemo<LongMessagePresentation>(
    () => ({
      collapse: collapseOf(paintRow, bodyWidth, drawsChips),
      readMoreTextStyle: { ...READ_MORE_TEXT_STYLE, color: readMore },
      fade: { color: rowBackground, height: COLLAPSE_FADE_HEIGHT },
    }),
    [bodyWidth, drawsChips, paintRow, readMore, rowBackground],
  );

  const handlePress = useCallback((): void => {
    if (shouldIgnoreBubblePress()) return;
    onPress();
  }, [onPress, shouldIgnoreBubblePress]);

  const timeLabel = lowerMeridiem(paintRow.timeLabel);
  const accessibilityLabel = [
    isSelf ? 'You' : sender.displayName,
    timeLabel,
    isDeleted ? 'Message deleted' : paintRow.body.plainText.trim(),
  ]
    .filter(Boolean)
    .join(', ');
  // The controls inside the row (the face and name, cards, reactions, thread,
  // a plan's fold, a code block's buttons, chips) are reachable by a screen reader
  // only when the row itself is not one element. A continuation's plan leaves
  // no words to stand for the message, so that row stays one element.
  const opensProfile = !isContinuation && !!handleNamePress && !!sender.senderId;
  const hasAttachments = useMemo(
    () => activeAttachmentsOf(conversation.initialMessageAttachments).length > 0,
    [conversation.initialMessageAttachments],
  );
  const hasControls =
    opensProfile ||
    (!isDeleted &&
      (!!plan ||
        hasCode ||
        hasSmartLinks ||
        (!!paintRow.ticketPreview && !!onTicketPress) ||
        !!linkPreview ||
        hasAttachments ||
        hasReactions ||
        showThread));
  const splitForScreenReader = hasControls && !(isContinuation && !!plan);
  // A plan's fold, a code block's buttons and chips are controls in the
  // words, so those words sit outside the summary that stands for the message.
  const wordsOutsideSummary = splitForScreenReader && (!!plan || hasCode || hasSmartLinks);
  const rowActions = useMemo(
    () => (accessibilityActions && onAccessibilityAction ? accessibilityActions : []),
    [accessibilityActions, onAccessibilityAction],
  );
  // With the row split, its header and words stand for the message and carry
  // its press, hold and swipes.
  const summaryActions = useMemo(
    () => [ACTIVATE_ACTION, ...(onLongPress ? [LONG_PRESS_ACTION] : []), ...rowActions],
    [onLongPress, rowActions],
  );
  const handleSummaryAction = useCallback(
    (event: AccessibilityActionEvent): void => {
      const { actionName } = event.nativeEvent;
      if (actionName === 'activate') handlePress();
      else if (actionName === 'longpress') onLongPress?.();
      else onAccessibilityAction?.(event);
    },
    [handlePress, onAccessibilityAction, onLongPress],
  );

  const header = isContinuation ? null : (
    <View className={MESSAGE_HEADER_CLASS} style={MESSAGE_HEADER_STYLE}>
      <Text
        className={isSelf ? MESSAGE_SELF_NAME_TEXT_CLASS : MESSAGE_NAME_TEXT_CLASS}
        numberOfLines={1}
        {...(opensProfile ? { onPress: handleNamePress } : {})}
      >
        {isSelf ? 'You' : sender.displayName}
      </Text>
      {isAgent ? <AgentTag /> : null}
      <PaintTimeLabel
        messageId={paintRow.messageId}
        timeLabel={timeLabel}
        textClass={MESSAGE_META_TEXT_CLASS}
      />
      {isDeleted ? null : <MessageMarks showEdited={!editedUnderWords} />}
    </View>
  );
  const words = (
    <SmartLinkHoldContext.Provider value={onLongPress}>
      <ContinuationMarksRow
        isContinuation={isContinuation}
        hasWords={hasWords}
        showEdited={!editedUnderWords}
      >
        {plan ? (
          // An agent's plan is drawn as its own card in place of the words.
          <View className='mt-1'>
            <AgentPlanCard key={paintRow.messageId} plan={plan} />
          </View>
        ) : (
          <View>
            <View style={{ marginBottom: hasWords ? -CONTENT_INNER_MARGIN - guardLift : 0 }}>
              {drawsRich ? (
                <ConversationComposer.Content
                  lineHeight={MESSAGE_BODY_LINE_HEIGHT}
                  presentation={presentation}
                  codeBlockStyle={framedCodeBlock}
                  {...(hasFlowJson ? {} : { markdownBody: ConversationMarkdownBody })}
                />
              ) : hasWords ? (
                <PaintPreviewText
                  key={paintRow.conversationId}
                  row={paintRow}
                  className='mb-2.5'
                  hydrateInlineEmoji={hydrateInlineEmoji}
                  lineHeight={MESSAGE_BODY_LINE_HEIGHT}
                  presentation={presentation}
                  isExpanded={isContentExpanded}
                  onExpand={onContentExpanded}
                />
              ) : null}
            </View>
            {editedUnderWords ? (
              // At the bottom right of the words, whichever renderer drew them.
              <View className='items-end'>
                <EditedMark />
              </View>
            ) : null}
          </View>
        )}
      </ContinuationMarksRow>
    </SmartLinkHoldContext.Provider>
  );
  const lead = (
    <>
      {header}
      {isDeleted ? (
        <ConversationComposer.Deleted />
      ) : (
        <>
          {/* Mounted only when they draw (as their own guards read it), so a plain row runs none of their hooks. */}
          {summary?.showInChannel && parentMessage ? (
            <ConversationComposer.RepliedToThread />
          ) : null}
          {forwarded ? <ConversationComposer.Forwarded className='mb-2.5' /> : null}
          {wordsOutsideSummary ? null : words}
        </>
      )}
    </>
  );

  return (
    <Pressable
      ref={rowRef}
      {...(splitForScreenReader
        ? { accessible: false }
        : {
            accessibilityRole: 'button' as const,
            accessibilityLabel,
            ...(rowActions.length > 0 ? { accessibilityActions: rowActions } : {}),
            ...(onAccessibilityAction ? { onAccessibilityAction } : {}),
          })}
      onPress={handlePress}
      {...(onLongPress ? { onLongPress } : {})}
      delayLongPress={LONG_PRESS_DELAY_MS}
      className='flex-row'
      style={isContinuation && !isLifted ? getContinuationRowStyle : getMessageRowStyle}
    >
      <View style={MESSAGE_AVATAR_COLUMN_STYLE}>
        {isContinuation ? null : <MessageAvatar paintRow={paintRow} />}
        {showThread ? (
          // Starts under the avatar (a row with a strip always has one: see
          // `isContinuationRow`) and ends level with the strip's centre, so it
          // reads as the author's thread. The strip is a fixed height for this.
          <View
            className='flex-1 border-b border-l border-spaces-border'
            style={THREAD_HOOK_STYLE}
          />
        ) : null}
      </View>

      <View className='min-w-0 flex-1'>
        {splitForScreenReader ? (
          <View
            accessible
            accessibilityRole='button'
            accessibilityLabel={accessibilityLabel}
            accessibilityActions={summaryActions}
            onAccessibilityAction={handleSummaryAction}
          >
            {lead}
          </View>
        ) : (
          lead
        )}

        {isDeleted ? null : (
          <>
            {wordsOutsideSummary ? words : null}
            {paintRow.ticketPreview ? (
              // A ticket row has no words, so its card sits right under the header (Figma: 4 below it).
              <View style={hasWords ? EXTRAS_GAP_STYLE : CARD_UNDER_HEADER_STYLE}>
                <TicketCard
                  ticket={paintRow.ticketPreview}
                  ticketMd={conversation.ticket_md}
                  onPress={onTicketPress}
                  onLongPress={onTicketPress ? onLongPress : undefined}
                />
              </View>
            ) : null}
            {linkPreview ? (
              <View style={EXTRAS_GAP_STYLE}>
                {pullRequest ? (
                  <PullRequestCard
                    preview={linkPreview}
                    pullRequest={pullRequest}
                    onLongPress={onLongPress}
                  />
                ) : (
                  <LinkCard preview={linkPreview} />
                )}
              </View>
            ) : null}
            {hasAttachments ? <MessageAttachments /> : null}
            {paintRow.allAttachmentsDeleted ? (
              <Text
                className='text-body font-spaces-normal italic text-spaces-subtle'
                style={EXTRAS_GAP_STYLE}
              >
                {DELETED_ATTACHMENT_PLACEHOLDER}
              </Text>
            ) : null}
            {pending && getStatus(pending) === 'failed' ? (
              <SendFailedNote marginTop={MESSAGE_EXTRAS_GAP} />
            ) : null}
            {hasReactions ? (
              <View style={EXTRAS_GAP_STYLE}>
                <ReactionChips
                  // Keyed by message, so a recycled row never keeps another message's open sheet.
                  key={paintRow.messageId}
                  paintRow={paintRow}
                  isPending={pending !== null}
                  currentUser={currentUser}
                  hydrateCustomEmoji={isRich ? allowInlineEmojiHydration : hydrateInlineEmoji}
                />
              </View>
            ) : null}
            {showThread ? (
              <View style={EXTRAS_GAP_STYLE}>
                <ThreadStrip
                  paintRow={paintRow}
                  lastActivityAt={conversation.lastActivityAt}
                  onPress={onThreadPress}
                />
              </View>
            ) : null}
          </>
        )}
      </View>
    </Pressable>
  );
}

/** "(edited)" in the quiet meta text, for the same messages the shared mark covers. */
function EditedMark(): ReactElement | null {
  const { summary, kind } = useConversationComposer();
  if (kind !== 'CURRENT_USER' && kind !== 'OTHER_USER') return null;
  if (!summary?.edited) return null;
  return <Text className={MESSAGE_META_TEXT_CLASS}>(edited)</Text>;
}

/**
 * Edited, bookmarked and pinned. The shared bookmark and pin marks are mounted
 * only when they draw, by their own conditions, so a plain row runs none of
 * their hooks.
 */
function MessageMarks({ showEdited }: { showEdited: boolean }): ReactElement {
  const { summary, item } = useConversationComposer();
  const { isEntityBookmarked } = useUserBookmarks();
  const messageId = summary?.messageId ?? item.initialMessageId ?? '';
  const isBookmarked = !!messageId && !!isEntityBookmarked(messageId, BookmarkEntityType.MESSAGE);
  return (
    <>
      {showEdited ? <EditedMark /> : null}
      {isBookmarked ? <ConversationComposer.Bookmarked /> : null}
      {item.pinned ? <ConversationComposer.Pinned /> : null}
    </>
  );
}

/**
 * A continuation has no header to carry its marks, so they follow the words
 * on the right, taking their own width so a full first line never runs under
 * them. A full row's words are passed through as they are.
 */
function ContinuationMarksRow({
  isContinuation,
  hasWords,
  showEdited,
  children,
}: {
  isContinuation: boolean;
  hasWords: boolean;
  showEdited: boolean;
  children: ReactElement;
}): ReactElement {
  if (!isContinuation) return children;
  return (
    <View className='flex-row' style={MARKS_STYLE}>
      <View className='min-w-0 flex-1'>{children}</View>
      <View className='flex-row items-center' style={hasWords ? MARKS_ON_LINE_STYLE : MARKS_STYLE}>
        <MessageMarks showEdited={showEdited} />
      </View>
    </View>
  );
}
