import { useCallback, type ReactElement } from 'react';
import { Text, Pressable, View } from 'react-native';
import { KeyboardGestureArea } from 'react-native-keyboard-controller';
import { ChannelVisibility } from '@xyne/shared';
import { useSharedValue } from 'react-native-reanimated';

import { ChatList } from '@/src/features/chat/v2/components/chat/chat-list';
import { ChatComposerDock } from '@/src/features/chat/v2/components/chat/chat-composer-dock';
import { ChatUserProfileActionsSheetProvider } from '@/src/features/chat/v2/components/chat/chat-user-profile-actions-sheet';
import { JoinChannelCard } from '@/src/components/chat/join-channel-card';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { isSelfDmChannel } from '@/src/utils/channel-utils';
import {
  CHAT_KEYBOARD_GESTURE_INTERPOLATOR,
  CHAT_KEYBOARD_GESTURE_OFFSET,
} from '@/src/features/chat/v2/chatKeyboardConfig';
import {
  ChatChannelMessageActionsController,
  ScrollToBottomButtonController,
} from '@/src/features/chat/v2/screens/chat-channel-controllers';
import { useChatChannelController } from '@/src/features/chat/v2/screens/useChatChannelController';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { useGlassHeaderHeight } from '@/src/ui/glass-header';

import {
  composerPlaceholder,
  conversationKindOf,
  conversationTitle,
} from '../model/conversation-title';
import { ChannelFindProvider } from '../hooks/use-channel-find';
import { useConversationKeepsTail } from '../hooks/use-conversation-keeps-tail';
import { CONVERSATION_CHANNEL_SKIN } from '../skin';
import { CaughtUpMarker } from './caught-up-marker';
import { FindResults } from './channel-info/find-results';
import { ConversationPaletteProvider } from './conversation-palette';
import { ChannelHeader } from './channel-header';
import { MessageInput } from './composer/message-input';
import { SwipeActionRunnerProvider } from './swipe-action-runner';

const FLEX_STYLE = { flex: 1 } as const;

/**
 * The redesigned channel screen. The controller is the classic screen's, so
 * loading, unread handling, sending, actions and keyboard behaviour are shared;
 * this file only draws the header and hands the list its row renderers, and
 * lays find-in-this-channel results over the list while find is open.
 */
export const ConversationChannelScreen = (): ReactElement => {
  const { userID } = useAuthContextValues();
  const {
    channelId,
    conversationId,
    messageId,
    createdAt,
    postPaintReady,
    richHydrationReady,
    handleBackNavigation,
    isResolvingLinkUnavailable,
    router,
    chatListRef,
    chatListCurrentUser,
    channelType,
    isNotificationOpen,
    isLinkResolving,
    openStartedAtMs,
    telemetryNotificationOpenKind,
    chatOpenEntryPoint,
    isUnreadOpen,
    frozenUnreadBoundaryLastViewedAt,
    frozenUnreadBoundaryLastViewedConversationId,
    frozenUnreadLastActivityAt,
    frozenUnreadCount,
    composerGeometry,
    freeze,
    keyboardGeometry,
    handleMessagePress,
    handleMessageLongPress,
    handleScrolledUpChange,
    handleChatListFirstLayout,
    handleChatListInitialLoadComplete,
    handleChatListInitialLoadStateChange,
    handleOpenPlaceholderChange,
    isComposerDisabled,
    handleComposerShellReady,
    screenOpenIdentityKey,
    scrollToBottomButtonRef,
    handleScrollToBottomPress,
    shouldShowJoinChannel,
    activeChannel,
    includeBottomSafeArea,
    handleSend,
    editingTarget,
    handleCancelEdit,
    isDM,
    displayName,
    messageActionsControllerRef,
    currentUser,
    handleEditInChat,
    handleBeforeMarkUnread,
    handleMarkUnreadFailure,
    handleActionsSheetOpenChange,
    handleActionsSheetDismiss,
  } = useChatChannelController(CONVERSATION_CHANNEL_SKIN);

  // A shared value, so the caption flips without re-rendering the screen and its list.
  const isDraggingPastNewest = useSharedValue(false);
  const handleDragPastNewestChange = useCallback(
    (isPast: boolean): void => {
      isDraggingPastNewest.set(isPast);
    },
    [isDraggingPastNewest],
  );

  const handleComposerLayout = useConversationKeepsTail(
    chatListRef,
    composerGeometry.onComposerLayout,
    screenOpenIdentityKey,
  );

  // The header floats over the messages; they start below it.
  const contentTopInset = useGlassHeaderHeight();

  const conversationKind = isDM ? 'dm' : conversationKindOf(channelType);
  const isPrivateConversation =
    conversationKind === 'channel' && activeChannel?.visibility === ChannelVisibility.PRIVATE;
  const isSelfDm =
    conversationKind === 'dm' && activeChannel != null && isSelfDmChannel(activeChannel, userID);

  return (
    <View className='flex-1 bg-spaces-background'>
      <ChannelFindProvider
        channelId={channelId ?? ''}
        channelLabel={conversationTitle(displayName, conversationKind, isPrivateConversation)}
      >
        <ChatUserProfileActionsSheetProvider>
          <ConversationPaletteProvider canReact={!shouldShowJoinChannel}>
            <SwipeActionRunnerProvider
              currentUserId={currentUser?.id}
              isChannelArchived={Boolean(activeChannel?.isArchived)}
              channelName={displayName}
              channelScopeType={channelType}
            >
              <KeyboardGestureArea
                interpolator={CHAT_KEYBOARD_GESTURE_INTERPOLATOR}
                offset={CHAT_KEYBOARD_GESTURE_OFFSET}
                style={FLEX_STYLE}
              >
                {/* On Android the header's backdrop blurs only what sits in a target. */}
                <BlurTarget style={FLEX_STYLE}>
                  {isResolvingLinkUnavailable ? (
                    <View className='flex-1 items-center justify-center gap-3 px-6'>
                      <Text className='text-center text-body-sm font-spaces-normal text-spaces-foreground'>
                        This message is unavailable.
                      </Text>
                      <Pressable
                        accessibilityRole='button'
                        onPress={() => router.setParams({ resolving: '1' })}
                      >
                        <Text className='text-body-sm font-spaces-normal text-spaces-accent'>
                          Try again
                        </Text>
                      </Pressable>
                    </View>
                  ) : (
                    <ChatList
                      // Reset message state for a channel switch or a late-resolved
                      // notification cursor. The shared hook reads its initial window
                      // once, so the cursor must be present when this list mounts.
                      key={`${channelId}:${createdAt ?? ''}`}
                      ref={chatListRef}
                      channelId={channelId ?? ''}
                      conversationId={conversationId}
                      messageId={messageId}
                      createdAt={createdAt}
                      currentUser={chatListCurrentUser}
                      channelType={channelType}
                      liveHydrationEnabled={postPaintReady}
                      richHydrationEnabled={richHydrationReady}
                      isNotificationOpen={isNotificationOpen}
                      isLinkResolving={isLinkResolving}
                      openStartedAtMs={openStartedAtMs}
                      notificationOpenKind={telemetryNotificationOpenKind}
                      entryPoint={chatOpenEntryPoint}
                      isUnreadOpen={isUnreadOpen}
                      unreadBoundaryLastViewedAt={frozenUnreadBoundaryLastViewedAt}
                      unreadBoundaryLastViewedConversationId={
                        frozenUnreadBoundaryLastViewedConversationId
                      }
                      unreadLastActivityAt={frozenUnreadLastActivityAt}
                      unreadCount={frozenUnreadCount}
                      composerGeometry={composerGeometry}
                      freeze={freeze}
                      keyboardOffset={keyboardGeometry.listOffset}
                      onMessagePress={handleMessagePress}
                      onMessageLongPress={handleMessageLongPress}
                      onScrolledUpChange={handleScrolledUpChange}
                      onDragPastNewestChange={handleDragPastNewestChange}
                      onFirstLayout={handleChatListFirstLayout}
                      onInitialLoadComplete={handleChatListInitialLoadComplete}
                      onInitialLoadStateChange={handleChatListInitialLoadStateChange}
                      onOpenPlaceholderChange={handleOpenPlaceholderChange}
                      renderers={CONVERSATION_CHANNEL_SKIN.rows}
                      contentTopInset={contentTopInset}
                    />
                  )}
                  <FindResults
                    currentUserId={currentUser?.id}
                    composerHeight={composerGeometry.totalHeight}
                    keyboardListOffset={keyboardGeometry.listOffset}
                    topInset={contentTopInset}
                  />
                </BlurTarget>
              </KeyboardGestureArea>
            </SwipeActionRunnerProvider>
          </ConversationPaletteProvider>
        </ChatUserProfileActionsSheetProvider>

        <ChannelHeader
          channelId={channelId ?? ''}
          postPaintReady={postPaintReady}
          onBack={handleBackNavigation}
        />
      </ChannelFindProvider>

      <ChatComposerDock
        composerHeight={composerGeometry.totalHeight}
        disabled={isComposerDisabled}
        onComposerHeight={composerGeometry.onComposerHeight}
        keyboardGeometry={keyboardGeometry}
        onComposerLayout={handleComposerLayout}
        intrinsicContentHeight={CONVERSATION_CHANNEL_SKIN.composer?.intrinsicHeight === true}
        onShellReady={handleComposerShellReady}
        shellReadyKey={screenOpenIdentityKey}
        scrollToBottomSlot={
          <>
            <CaughtUpMarker
              visible={isDraggingPastNewest}
              composerHeight={composerGeometry.totalHeight}
            />
            <ScrollToBottomButtonController
              key={`scroll-to-bottom:${screenOpenIdentityKey}`}
              ref={scrollToBottomButtonRef}
              composerHeight={composerGeometry.totalHeight}
              enabled={postPaintReady}
              onPress={handleScrollToBottomPress}
              skin={CONVERSATION_CHANNEL_SKIN}
            />
          </>
        }
      >
        {shouldShowJoinChannel ? (
          <JoinChannelCard channelId={channelId ?? ''} channelTitle={activeChannel?.name} />
        ) : (
          <MessageInput
            // Remount the composer on a channel switch so no draft, attachment,
            // or in-flight compose state from a previous channel (e.g. a DM) can
            // be sent into the newly opened channel. Mirrors the ChatList key above.
            key={channelId}
            conversationId={channelId ?? ''}
            disabled={isComposerDisabled}
            includeBottomSafeArea={includeBottomSafeArea}
            onSend={handleSend}
            editingMessage={editingTarget}
            onCancelEdit={handleCancelEdit}
            placeholder={composerPlaceholder(displayName, conversationKind, {
              isPrivate: isPrivateConversation,
              isSelfDm,
            })}
          />
        )}
      </ChatComposerDock>

      <ChatChannelMessageActionsController
        key={screenOpenIdentityKey}
        ref={messageActionsControllerRef}
        currentUserId={currentUser?.id}
        isChannelArchived={Boolean(activeChannel?.isArchived)}
        channelName={displayName}
        channelScopeType={channelType}
        disabled={shouldShowJoinChannel}
        onEditInChat={handleEditInChat}
        onBeforeMarkUnread={handleBeforeMarkUnread}
        onMarkUnreadFailure={handleMarkUnreadFailure}
        onActionsOpenChange={handleActionsSheetOpenChange}
        onActionsDismiss={handleActionsSheetDismiss}
        skin={CONVERSATION_CHANNEL_SKIN}
      />
    </View>
  );
};
