import { memo, useCallback, useMemo, type ReactElement } from 'react';
import {
  Pressable,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type PressableProps,
} from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { getStatus, usePendingByMessageId } from '@xyne/shared/messages';

import type { ConversationItem } from '@/src/features/chat/v2/components/conversation-composer';

import type { ChatMessageRowRendererProps } from '@/src/features/chat/v2/components/chat/chat-renderers';
import {
  ChatMessageListRow,
  ChatMessageRowShell,
  useChatMessageRowInteractions,
  useChatMessageRowInteractionsWithPending,
  useChatMessageRowState,
  useInitialMessageFacts,
  type ChatMessageListRowProps,
} from '@/src/features/chat/v2/components/chat/chat-message-list-row';

import { LONG_PRESS_DELAY_MS } from '../constants/interaction';
import { useIsContinuation, useRowFlow } from '../hooks/use-row-flow';
import { useCallCard, type CallCardView } from '../hooks/use-call-card';
import { useFlatHoldCopy } from '../hooks/use-flat-hold-copy';
import { useHoldSource } from '../hooks/use-hold-source';
import type { AgentPlan } from '../model/agent-plan';
import {
  callCardModel,
  callPeopleLabel,
  parseCallMetadata,
  type CallCardModel,
} from '../model/call-card';
import { isRestyledRow, isUnreadableMessage } from '../model/row-policy';
import { runRowRole } from '../model/system-event';
import { systemRowKind } from '../model/system-row';
import { swipeDirections, type SwipeActionId } from '../model/swipe-actions';
import { useConversationCanReact } from './conversation-palette';
import { CallMessage } from './cards/call-card';
import { FlatMessage, type FlatMessageContentProps } from './flat-message';
import { getMessageRowStyle, MESSAGE_ROW_STYLE } from '../constants/message-rows';
import { SwipeActions } from './swipe-actions';
import { useRunSwipeAction } from './swipe-action-runner';
import { SystemEventGroup } from './system-event-row';
import { parseInitialMessageMdCached } from '@/src/features/chat/v2/paint/initialMessageCache';

/**
 * The channel list's message row in the redesigned layout.
 *
 * Calls and plain system notices are drawn as the flat layout's own system
 * rows (see `systemRowKind`); a run of joins is drawn by its first row, the
 * rest drawing nothing (see `runRowRole`). Other rows the flat layout does not restyle
 * (see `isRestyledRow`) are handed to the classic row untouched; everything
 * else is a `FlatMessage` driven by the classic row's own state and press
 * behaviour.
 */
export const MessageRow = memo(function MessageRow({
  previousPaint,
  previousConversation,
  run,
  ...props
}: ChatMessageRowRendererProps): ReactElement | null {
  const { item, conversation } = props;
  const facts = useInitialMessageFacts(conversation);
  const { initialMessageSummary } = facts;
  const { plan, isClassicFlow } = useRowFlow(facts);

  const runRole = run
    ? runRowRole(
        run.index,
        run.members.map(member => member.paint.conversationId),
        props.targetConversationId,
      )
    : 'single';
  if (runRole === 'hidden') return null;

  if (conversation && isUnreadableMessage(conversation.initial_message_md)) return <View />;
  const systemKind = conversation
    ? systemRowKind({
        rowKind: item.paint.rowKind,
        hasRecordingPreview: !!item.paint.recordingPreview,
        isTicketActivity: item.paint.isTicketActivity === true,
        isFlowJson: isClassicFlow,
        metadata: initialMessageSummary?.metadata,
      })
    : null;
  if (conversation && systemKind) {
    return (
      <SystemRow
        {...props}
        conversation={conversation}
        kind={systemKind}
        metadata={initialMessageSummary?.metadata}
        run={runRole === 'group' ? run : undefined}
      />
    );
  }
  if (!conversation || !isRestyledRow(item.paint, { isFlowJson: isClassicFlow })) {
    return <ChatMessageListRow {...props} />;
  }

  return (
    <FlatRow
      {...props}
      conversation={conversation}
      previousPaint={previousPaint}
      previousConversation={previousConversation}
      plan={plan}
      isShownInChannel={initialMessageSummary?.showInChannel === true}
    />
  );
});

const REPLY_ACTION: AccessibilityActionInfo = { name: 'replyInThread', label: 'Reply in thread' };
const JOIN_CALL_ACTION: AccessibilityActionInfo = { name: 'joinCall', label: 'Join' };
const JOIN_CALL_ACTIONS = [JOIN_CALL_ACTION];
const ASK_AI_ACTION: AccessibilityActionInfo = { name: 'askAI', label: 'Ask AI' };
const ACTION_BY_NAME: Readonly<Record<string, SwipeActionId>> = {
  [REPLY_ACTION.name]: 'reply-in-thread',
  [ASK_AI_ACTION.name]: 'ask-ai',
};

type FlatRowProps = Omit<ChatMessageListRowProps, 'conversation'> & {
  conversation: NonNullable<ChatMessageListRowProps['conversation']>;
  previousPaint: ChatMessageRowRendererProps['previousPaint'];
  previousConversation: ChatMessageRowRendererProps['previousConversation'];
  plan: AgentPlan | null;
  /**
   * A thread reply also sent to the conversation: it offers no reply swipe, as its thread is
   * the parent's.
   */
  isShownInChannel: boolean;
};

function FlatRow({
  item,
  channelType,
  targetConversationId,
  animateEntrance,
  currentUser,
  conversation,
  presentationStore,
  handleTargetRowReady,
  isRichRenderingEnabled,
  onRowContentExpanded,
  onMessageLongPress,
  onMessagePress,
  previousPaint,
  previousConversation,
  plan,
  isShownInChannel,
}: FlatRowProps): ReactElement {
  const { presentation, showRichShell, allowMediaHydration } = useChatMessageRowState({
    item,
    conversation,
    presentationStore,
    isRichRenderingEnabled,
  });
  const pending = usePendingByMessageId(item.paint.messageId ?? '');
  const isContinuation = useIsContinuation(previousPaint, previousConversation, item.paint, {
    showsSendStatus: pending !== null && getStatus(pending) !== null,
  });
  const flatProps: FlatMessageContentProps = {
    paintRow: item.paint,
    conversation,
    currentUser,
    channelType,
    isContentExpanded: presentation.expanded,
    onContentExpanded: onRowContentExpanded,
    isRich: showRichShell,
    allowMediaHydration,
    allowInlineEmojiHydration: showRichShell,
    hydrateInlineEmoji: isRichRenderingEnabled || item.paint.body.customEmojiIds.length > 0,
    isContinuation,
    plan,
    pending,
  };
  const { rowRef, registerHold } = useFlatHoldCopy(flatProps);
  // The hold menu takes the touch from here; a drag that follows must not swipe the row.
  const swipeHeld = useSharedValue(false);
  const handleHold = useCallback(
    (held: ConversationItem): void => {
      swipeHeld.set(true);
      registerHold(item.paint.messageId);
      onMessageLongPress(held);
    },
    [item.paint.messageId, onMessageLongPress, registerHold, swipeHeld],
  );
  const { handlePress, handleLongPress } = useChatMessageRowInteractionsWithPending({
    item,
    conversation,
    onMessageLongPress: handleHold,
    onMessagePress,
    pending,
  });

  const handleThreadPress = useCallback((): void => {
    onMessagePress(conversation, item.paint);
  }, [conversation, item.paint, onMessagePress]);

  const runSwipeAction = useRunSwipeAction();
  const canReact = useConversationCanReact();
  const isPending = pending !== null;
  const directions = useMemo(
    () =>
      swipeDirections({
        canAct: canReact && runSwipeAction !== null,
        isPending,
        isDeleted: !!item.paint.isDeleted,
        isShownInChannel,
      }),
    [canReact, isPending, isShownInChannel, item.paint.isDeleted, runSwipeAction],
  );
  const handleSwipeAction = useCallback(
    (action: SwipeActionId): void => runSwipeAction?.(conversation, action),
    [conversation, runSwipeAction],
  );
  const accessibilityActions = useMemo(
    () => [
      ...(directions.reply ? [REPLY_ACTION] : []),
      ...(directions.askAI ? [ASK_AI_ACTION] : []),
    ],
    [directions],
  );
  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent): void => {
      const action = ACTION_BY_NAME[event.nativeEvent.actionName];
      if (action) handleSwipeAction(action);
    },
    [handleSwipeAction],
  );

  return (
    <ChatMessageRowShell
      rowId={item.id}
      targetConversationId={targetConversationId}
      animateEntrance={animateEntrance}
      handleTargetRowReady={handleTargetRowReady}
    >
      <SwipeActions
        rowKey={item.id}
        directions={directions}
        onCommit={handleSwipeAction}
        held={swipeHeld}
      >
        <FlatMessage
          {...flatProps}
          rowRef={rowRef}
          onPress={handlePress}
          onLongPress={handleLongPress}
          onThreadPress={handleThreadPress}
          {...(accessibilityActions.length > 0
            ? { accessibilityActions, onAccessibilityAction: handleAccessibilityAction }
            : {})}
        />
      </SwipeActions>
    </ChatMessageRowShell>
  );
}

type SystemRowProps = Omit<ChatMessageListRowProps, 'conversation'> & {
  conversation: NonNullable<ChatMessageListRowProps['conversation']>;
  kind: 'call' | 'event';
  /** The message's raw metadata: the call's, or the names an event carries. */
  metadata: string | null | undefined;
  /** The run of joins this row heads, drawn as one line. */
  run: ChatMessageRowRendererProps['run'];
};

/**
 * A system row the flat layout draws itself (see `systemRowKind`). An event
 * is a quiet centred line with nothing to act on. A call is drawn as a
 * message from whoever started it (the call message's own sender is
 * "system"), its card in the body column, so it lines up with the messages
 * around it; its hold opens the same menu the classic call card did, lifting
 * a copy of the row. Only a call row loads its call (`useCallCard`); a call
 * message whose metadata does not read as a call is drawn as an event.
 */
function SystemRow({ kind, metadata, run, ...props }: SystemRowProps): ReactElement {
  const { createdAt } = props.item.paint;
  const callModel = useMemo(() => {
    const callMetadata = kind === 'call' ? parseCallMetadata(metadata) : null;
    return callMetadata ? callCardModel(callMetadata, createdAt) : null;
  }, [createdAt, kind, metadata]);
  return callModel ? (
    <CallSystemRow {...props} model={callModel} />
  ) : (
    <EventSystemRow {...props} metadata={metadata} run={run} />
  );
}

type SystemRowShellProps = Omit<SystemRowProps, 'kind' | 'metadata' | 'run'>;

/** A run of joins, or any other event, as one quiet line. */
function EventSystemRow({
  item,
  metadata,
  run,
  targetConversationId,
  animateEntrance,
  handleTargetRowReady,
}: SystemRowShellProps & Pick<SystemRowProps, 'metadata' | 'run'>): ReactElement {
  const events = useMemo(
    () =>
      run
        ? run.members.map(member => ({
            paint: member.paint,
            metadata: parseInitialMessageMdCached(member.conversation?.initial_message_md)
              ?.metadata,
          }))
        : [{ paint: item.paint, metadata }],
    [item.paint, metadata, run],
  );
  return (
    <ChatMessageRowShell
      rowId={item.id}
      targetConversationId={targetConversationId}
      animateEntrance={animateEntrance}
      handleTargetRowReady={handleTargetRowReady}
    >
      <SystemEventGroup events={events} />
    </ChatMessageRowShell>
  );
}

/** A call, drawn as a message from whoever started it. */
function CallSystemRow({
  item,
  conversation,
  model,
  targetConversationId,
  animateEntrance,
  handleTargetRowReady,
  onMessageLongPress,
  onMessagePress,
}: SystemRowShellProps & { model: CallCardModel }): ReactElement {
  // Null only without a model (see `useCallCard`), which this row always has.
  const call = useCallCard(model, item.paint.createdAt);
  const { handlePress, handleLongPress } = useChatMessageRowInteractions({
    item,
    conversation,
    onMessageLongPress,
    onMessagePress,
  });
  const content = call ? (
    <CallMessage
      view={call}
      channelId={item.paint.channelId}
      conversationId={item.paint.conversationId}
      messageId={item.paint.messageId}
      timeLabel={item.paint.timeLabel}
    />
  ) : null;
  const { rowRef, registerHold } = useHoldSource(() => (
    <View className='flex-row' style={MESSAGE_ROW_STYLE}>
      {content}
    </View>
  ));
  const handleHold = useCallback((): void => {
    registerHold(item.paint.messageId);
    handleLongPress();
  }, [handleLongPress, item.paint.messageId, registerHold]);
  const openCall = call?.openCall;
  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent): void => {
      if (event.nativeEvent.actionName === JOIN_CALL_ACTION.name) openCall?.();
    },
    [openCall],
  );

  return (
    <ChatMessageRowShell
      rowId={item.id}
      targetConversationId={targetConversationId}
      animateEntrance={animateEntrance}
      handleTargetRowReady={handleTargetRowReady}
    >
      {call ? (
        <Pressable
          ref={rowRef}
          // Once you are in the call, the row takes you back to it.
          onPress={call.state === 'in' && call.openCall ? call.openCall : handlePress}
          onLongPress={handleHold}
          delayLongPress={LONG_PRESS_DELAY_MS}
          className='flex-row'
          style={getMessageRowStyle}
          {...callRowAccessibility(call, handleAccessibilityAction)}
        >
          {content}
        </Pressable>
      ) : null}
    </ChatMessageRowShell>
  );
}

/**
 * A going call is one element a screen reader can open and hold, Join being
 * one of its actions; an ended one leaves its face and buttons reachable.
 */
function callRowAccessibility(
  call: CallCardView,
  onAccessibilityAction: (event: AccessibilityActionEvent) => void,
): PressableProps {
  if (call.state === 'in') {
    return {
      accessibilityRole: 'button',
      accessibilityLabel: `You're in this call, ${call.title}`,
      accessibilityHint: 'Opens the call',
    };
  }
  if (call.state !== 'live') return { accessible: false };
  const people = callPeopleLabel(call.peopleIds.length);
  return {
    accessibilityRole: 'button',
    accessibilityLabel: [`Live call, ${call.title}`, call.startedLabel, people]
      .filter(Boolean)
      .join(', '),
    ...(call.openCall ? { accessibilityActions: JOIN_CALL_ACTIONS, onAccessibilityAction } : {}),
  };
}
