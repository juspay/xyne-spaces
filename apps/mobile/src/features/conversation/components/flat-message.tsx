import {
  Fragment,
  memo,
  useCallback,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import {
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type GestureResponderEvent,
  type PressableStateCallbackType,
  type ViewInstance,
} from 'react-native';
import { BookmarkEntityType, ChannelScopeType, MessageType, type User } from '@xyne/shared';
import { getStatus, type PendingMessage } from '@xyne/shared/messages';
import { AlertCircle, Clock, type LucideIcon } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { TEXT_STEPS } from '@/src/design-system/tokens';
import { PaintPreviewText } from '@/src/features/chat/v2/components/chat/chat-paint-row-lite';
import { ChatRenderProvider } from '@/src/features/chat/v2/components/chat/message-row';
import {
  ConversationComposer,
  useConversationComposer,
  type ConversationItem,
} from '@/src/features/chat/v2/components/conversation-composer';
import { TrailingMarkContext } from '@/src/features/chat/v2/components/conversation-composer/rich-inline-text';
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
  CONTINUATION_GAP,
  CONTINUATION_TOP_OFFSET,
  getDenseRowStyle,
  getMessageRowStyle,
  DENSE_ROW_GAP,
  DENSE_ROW_PADDING_Y,
  MESSAGE_AGENT_TAG_SPAN,
  MESSAGE_AVATAR_COLUMN_STYLE,
  MESSAGE_AVATAR_SIZE,
  MESSAGE_BODY_LINE_HEIGHT,
  MESSAGE_CARD_FRAME_PADDING,
  MESSAGE_EDITED_MARK_SPAN,
  MESSAGE_EXTRAS_GAP,
  MESSAGE_GAP,
  MESSAGE_HEADER_GAP,
  MESSAGE_HEADER_MARK_SPAN,
  MESSAGE_HEADER_STYLE,
  MESSAGE_META_TEXT_CLASS,
  MESSAGE_NAME_TO_WORDS,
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
import { metaTextWidth, splitHeaderName } from '../model/conversation-title';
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
const NAME_TO_WORDS_STYLE = { marginBottom: MESSAGE_NAME_TO_WORDS } as const;
/** A header line: the name's words, and on the first the time, centred on the name's line. */
const HEADER_LINE_CLASS = 'flex-row items-center';
/** The send status after the time, at the time's size. */
const SEND_STATUS_ICON_SIZE = 12;
/**
 * "(edited)": the `body-xs` step for facts about an item, in italic so it reads
 * as a note on the words rather than more of them. Run on inside the words it
 * takes no line height of its own, so it sits on their baseline.
 */
const INLINE_MARK_STYLE = {
  fontSize: TEXT_STEPS['body-xs'].size,
  letterSpacing: TEXT_STEPS['body-xs'].letterSpacing,
  fontStyle: 'italic',
} as const;
/** On a line of its own making (after the name, or under the words), it keeps a small text's line box. */
const EDITED_MARK_STYLE = {
  ...INLINE_MARK_STYLE,
  lineHeight: TEXT_STEPS['body-sm'].lineHeight,
} as const;

const ACTIVATE_ACTION: AccessibilityActionInfo = { name: 'activate' };
const LONG_PRESS_ACTION: AccessibilityActionInfo = { name: 'longpress' };

const getContinuationRowStyle = ({
  pressed,
}: PressableStateCallbackType): typeof CONTINUATION_ROW_STYLE =>
  pressed ? CONTINUATION_ROW_PRESSED_STYLE : CONTINUATION_ROW_STYLE;

// The same in a dense list, where the row above leaves less padding to pull up under.
const DENSE_CONTINUATION_ROW_STYLE = {
  ...CONTINUATION_ROW_STYLE,
  paddingBottom: DENSE_ROW_PADDING_Y,
  columnGap: DENSE_ROW_GAP,
  marginTop: CONTINUATION_GAP - DENSE_ROW_PADDING_Y,
} as const;
const DENSE_CONTINUATION_ROW_PRESSED_STYLE = {
  ...DENSE_CONTINUATION_ROW_STYLE,
  opacity: PRESSED_OPACITY,
} as const;
const getDenseContinuationRowStyle = ({
  pressed,
}: PressableStateCallbackType): typeof DENSE_CONTINUATION_ROW_STYLE =>
  pressed ? DENSE_CONTINUATION_ROW_PRESSED_STYLE : DENSE_CONTINUATION_ROW_STYLE;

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
  /** The day to show before the time ("Wednesday at 6:45 pm"), as every thread message does. */
  dayLabel?: string | undefined;
  /** Closer rows, as the thread sits its messages (see `getDenseRowStyle`). */
  isDense?: boolean | undefined;
  /** The row's pressable, so the hold menu can measure where to lift it from. */
  rowRef?: Ref<ViewInstance> | undefined;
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
  dayLabel,
  isDense = false,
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
  // "(edited)" follows the words when there are any; otherwise it stays beside the time.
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
  // The body, rich or its quick preview, runs it on after its last word; a
  // Flow card has no last word, so it keeps its own row.
  const isEdited = useIsEdited();
  const editedAfterWords = editedUnderWords && !hasFlowJson && isEdited;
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

  const clock = lowerMeridiem(paintRow.timeLabel);
  const timeLabel = dayLabel ? `${dayLabel} at ${clock}` : clock;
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
    <MessageHeader
      name={isSelf ? 'You' : sender.displayName}
      isSelf={isSelf}
      isAgent={isAgent}
      onNamePress={opensProfile ? handleNamePress : undefined}
      timeLabel={timeLabel}
      pending={pending}
      bodyWidth={bodyWidth}
      showMarks={!isDeleted}
      showEdited={!editedUnderWords}
    />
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
              {/* The words carry "(edited)" after their last word, as Slack's and Discord's do. */}
              <TrailingMarkContext.Provider value={editedAfterWords ? INLINE_EDITED_MARK : null}>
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
              </TrailingMarkContext.Provider>
            </View>
            {editedUnderWords && !editedAfterWords ? (
              // At the bottom right of the words the body cannot run it on after.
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
      style={
        isContinuation && !isLifted
          ? isDense
            ? getDenseContinuationRowStyle
            : getContinuationRowStyle
          : isDense
            ? getDenseRowStyle
            : getMessageRowStyle
      }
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

/** The clock of a send waiting on the connection, or the alert of one that failed. */
function SendStatusIcon({ pending }: { pending: PendingMessage | null }): ReactElement | null {
  const status = pending ? getStatus(pending) : null;
  if (status === 'connecting') return <SendStatusGlyph icon={Clock} tone='subtle' />;
  if (status === 'failed') return <SendStatusGlyph icon={AlertCircle} tone='danger' />;
  return null;
}

function SendStatusGlyph({
  icon,
  tone,
}: {
  icon: LucideIcon;
  tone: 'subtle' | 'danger';
}): ReactElement {
  const color = useCSSVariable(cssVar(tone)) as string;
  const Icon = icon;
  return (
    <>
      {' '}
      <Icon size={SEND_STATUS_ICON_SIZE} color={color} />
    </>
  );
}

/**
 * A message's name and time. The time keeps the end of the name's first line,
 * a size smaller and centred on its line; a long name carries on across a second
 * line under it, and the AGENT tag and marks follow the name's last word (on
 * the first line when they fit there). The split is worked out from estimated
 * glyph widths (see `splitHeaderName`), so the time never moves to the edge,
 * and what runs past the second line is cut with "…".
 */
function MessageHeader({
  name,
  isSelf,
  isAgent,
  onNamePress,
  timeLabel,
  pending,
  bodyWidth,
  showMarks,
  showEdited,
}: {
  name: string;
  isSelf: boolean;
  isAgent: boolean;
  onNamePress: ((event: GestureResponderEvent) => void) | undefined;
  timeLabel: string;
  pending: PendingMessage | null;
  bodyWidth: number;
  showMarks: boolean;
  showEdited: boolean;
}): ReactElement {
  const { item } = useConversationComposer();
  const isBookmarked = useIsBookmarked();
  const { fontScale } = useWindowDimensions();
  const isEdited = useIsEdited();
  const hasEditedMark = showEdited && isEdited;
  const tagsWidth =
    (isAgent ? MESSAGE_AGENT_TAG_SPAN : 0) +
    (showMarks && hasEditedMark ? MESSAGE_EDITED_MARK_SPAN : 0) +
    (showMarks && isBookmarked ? MESSAGE_HEADER_MARK_SPAN : 0) +
    (showMarks && item.pinned ? MESSAGE_HEADER_MARK_SPAN : 0);
  const timeWidth =
    metaTextWidth(timeLabel, fontScale) +
    (pending ? SEND_STATUS_ICON_SIZE + MESSAGE_HEADER_GAP : 0);
  const lines = useMemo(
    () =>
      splitHeaderName({
        name,
        firstRoom: bodyWidth - timeWidth - MESSAGE_HEADER_GAP,
        restRoom: bodyWidth,
        tagsWidth,
        fontScale,
      }),
    [bodyWidth, fontScale, name, tagsWidth, timeWidth],
  );
  const nameClass = isSelf ? MESSAGE_SELF_NAME_TEXT_CLASS : MESSAGE_NAME_TEXT_CLASS;
  const press = onNamePress ? { onPress: onNamePress } : {};
  // The tags run on inside the name's text, a space apart and a space after
  // the name; alone on the second line they start at its edge.
  const tagItems = [
    isAgent ? <AgentTag key='agent' /> : null,
    showMarks && hasEditedMark ? <EditedMark key='edited' /> : null,
    showMarks && isBookmarked ? <ConversationComposer.Bookmarked key='bookmarked' /> : null,
    showMarks && item.pinned ? <ConversationComposer.Pinned key='pinned' /> : null,
  ].filter(tag => tag !== null);
  const tags = (afterName: boolean): ReactNode =>
    tagItems.map((tag, index) => (
      <Fragment key={tag.key}>
        {afterName || index > 0 ? ' ' : null}
        {tag}
      </Fragment>
    ));

  return (
    <View style={NAME_TO_WORDS_STYLE}>
      <View className={HEADER_LINE_CLASS} style={MESSAGE_HEADER_STYLE}>
        <Text className={nameClass}>
          <Text {...press}>{lines.first}</Text>
          {lines.tagsOnSecondLine ? null : tags(true)}
        </Text>
        <Text className={`shrink-0 ${MESSAGE_META_TEXT_CLASS}`}>
          {timeLabel}
          <SendStatusIcon pending={pending} />
        </Text>
      </View>
      {lines.rest || (lines.tagsOnSecondLine && tagItems.length > 0) ? (
        <Text className={nameClass}>
          {lines.rest ? <Text {...press}>{lines.rest}</Text> : null}
          {lines.tagsOnSecondLine ? tags(!!lines.rest) : null}
        </Text>
      ) : null}
    </View>
  );
}

/** An edited person's message: the rows the shared edited mark covers, not a system or ticket row. */
function useIsEdited(): boolean {
  const { summary, kind } = useConversationComposer();
  return (kind === 'CURRENT_USER' || kind === 'OTHER_USER') && !!summary?.edited;
}

function useIsBookmarked(): boolean {
  const { summary, item } = useConversationComposer();
  const { isEntityBookmarked } = useUserBookmarks();
  const messageId = summary?.messageId ?? item.initialMessageId ?? '';
  return !!messageId && !!isEntityBookmarked(messageId, BookmarkEntityType.MESSAGE);
}

const EDITED_MARK_CLASS = 'font-spaces-normal text-spaces-subtle';

/** "(edited)" run on after a message's last word, on the words' own line. */
const INLINE_EDITED_MARK = (
  <Text className={EDITED_MARK_CLASS} style={INLINE_MARK_STYLE}>
    (edited)
  </Text>
);

/** "(edited)" in the quiet meta text, for the same messages the shared mark covers. */
function EditedMark(): ReactElement | null {
  if (!useIsEdited()) return null;
  return (
    <Text className={EDITED_MARK_CLASS} style={EDITED_MARK_STYLE}>
      (edited)
    </Text>
  );
}

/**
 * Edited, bookmarked and pinned. The shared bookmark and pin marks are mounted
 * only when they draw, by their own conditions, so a plain row runs none of
 * their hooks.
 */
function MessageMarks({ showEdited }: { showEdited: boolean }): ReactElement {
  const { item } = useConversationComposer();
  const isBookmarked = useIsBookmarked();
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
