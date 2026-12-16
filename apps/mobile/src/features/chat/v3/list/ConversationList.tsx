import { useCallback, useMemo, useRef, type ReactElement } from 'react';
import { useWindowDimensions, View } from 'react-native';
import type { LegendListRef } from '@legendapp/list/react-native';
import { KeyboardAwareLegendList, useKeyboardScrollToEnd } from '@legendapp/list/keyboard';
import { KeyboardGestureArea } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useChatRenderTokens as useResolvedChatRenderTokens } from '@/src/theme/useChatRenderTokens';
import { ConversationSkeleton } from '@/src/components/conversation-composer';

import {
  CHAT_KEYBOARD_GESTURE_INTERPOLATOR,
  CHAT_KEYBOARD_GESTURE_OFFSET,
  CHAT_KEYBOARD_SHOULD_PERSIST_TAPS,
  getChatKeyboardGeometry,
} from '../composer/chatKeyboardConfig';
import { useComposerReserve } from '../composer/useComposerReserve';
import { useListHolds } from '../composer/useListHolds';
import { useSendAndFollowTail } from '../composer/useSendAndFollowTail';
import { isErrorVisible } from '../machine/selectors';
import { keyExtractor } from '../model/rowType';
import { ChatRenderProvider } from '../theme/ChatRenderProvider';
import { FloatingDateHeader } from './FloatingDateHeader';
import { listChromeFor } from './listChrome';
import { useViewportTracking } from './useViewportTracking';
import { useFloatingDate } from './useFloatingDate';
import {
  canMountConversationList,
  jumpHighlightConversationId,
  placedTargetFromState,
} from './landing';
import { intentKeyFrom, legendListProps } from './legendListProps';
import { useHeightViolation } from './useHeightViolation';
import { useLandingMetrics } from './useLandingMetrics';
import { useListLayoutReadiness } from './useListLayoutReadiness';
import { useRestorePosition } from './useRestorePosition';
import { useScrollMode } from './useScrollMode';
import { useOpenListTelemetry, useUnreadOutcome } from '../observability/useOpenListTelemetry';
import { usePlacement } from './usePlacement';
import { useRowPresentation } from './useRowPresentation';
import { LIST_STYLE, listShellClass } from './conversationListHelpers';
import { ConversationListError } from './ConversationListError';
import { ConversationListCover, ConversationListDock } from './ConversationListChrome';
import { useListItemEvents } from './useListItemEvents';
import { useConversationListRenderItem } from './useConversationListRenderItem';
import { useLateUnreadDivider } from './useLateUnreadDivider';
import { useReportVisible } from './useReportVisible';
import { useOlderPageShimmer } from './useOlderPageShimmer';
import type { ConversationListProps } from './conversationList.types';

export type {
  ConversationComposer,
  ConversationListProps,
  ListEvent,
  RowEventKind,
} from './conversationList.types';

type ConversationListViewProps = ConversationListProps & {
  /** Hold the rows still while a sheet covers the list (v2 freezes under the actions sheet). */
  frozen?: boolean;
};

/** One list engine (design §6.1); channel and thread differ through data, not components. */
export function ConversationList({
  surface,
  state,
  rows,
  composer,
  composesOffline = false,
  hasReachedStart,
  atNewest = true,
  lateUnreadDivider = false,
  onPaginate,
  onRowEvent,
  onListEvent,
  frozen = false,
}: ConversationListViewProps): ReactElement {
  const { width: windowWidth } = useWindowDimensions();
  const renderTokens = useResolvedChatRenderTokens(windowWidth);
  const target = placedTargetFromState(state);
  const listRef = useRef<LegendListRef>(null);
  const composerRef = useRef<View>(null);
  const insets = useSafeAreaInsets();
  const keyboardGeometry = useMemo(() => getChatKeyboardGeometry(insets.bottom), [insets.bottom]);
  const { contentInsetEndAdjustment: composerReserve, onComposerLayout } = useComposerReserve(
    listRef,
    composerRef,
  );
  const { freeze, scrollMessageToEnd } = useKeyboardScrollToEnd({ listRef });
  const { modeRef, dispatchMode } = useScrollMode(target);
  const { floatingDate, rememberDate, onUserScroll, onViewportScroll } = useFloatingDate(
    surface,
    intentKeyFrom(state, surface),
  );
  const dataKey = intentKeyFrom(state, surface);
  const highlightedConversationId = jumpHighlightConversationId(rows, target);
  const { presentedRows, onToggleExpand } = useRowPresentation(
    rows,
    dataKey,
    highlightedConversationId,
  );
  usePlacement({
    listRef,
    rows: presentedRows,
    target,
    dataKey,
    status: state.status,
    packAtEnd: target?.kind === 'tail' && surface.kind === 'channel',
  });

  const onOpenLatest = useCallback((): void => onListEvent({ type: 'openLatest' }), [onListEvent]);
  const recordItemSizeChanged = useHeightViolation(listRef, dataKey);
  const isEditing = composer.editingMessage !== null && composer.editingMessage !== undefined;

  const { track: trackUnread, reportSeen } = useUnreadOutcome({
    surface,
    rows: presentedRows,
    isError: isErrorVisible(state),
    listRef,
  });
  const reportLandingMetrics = useLandingMetrics({
    listRef,
    rows: presentedRows,
    target,
    status: state.status,
    dataKey,
    onListEvent,
    onReport: reportSeen,
  });

  const { distanceRef, showJumpToLatest, syncViewport, onJumpToLatest } = useViewportTracking({
    listRef,
    modeRef,
    dispatchMode,
    onViewportScroll,
    reportLandingMetrics,
    atNewest,
    onOpenLatest,
  });

  const restore = useRestorePosition({
    modeRef,
    distanceRef,
    status: state.status,
    rows: presentedRows,
    target,
  });

  const { reportVisible, syncViewportAndRead } = useReportVisible({
    listRef,
    rows: presentedRows,
    onListEvent,
    syncViewport,
  });

  const oldestRowId = presentedRows[0] ? keyExtractor(presentedRows[0]) : null;
  const { showShimmer: showOlderShimmer, noteOlderRequested } = useOlderPageShimmer(
    hasReachedStart,
    oldestRowId,
  );
  const onStartReached = useCallback((): void => {
    noteOlderRequested();
    onPaginate('older');
  }, [noteOlderRequested, onPaginate]);

  const { listLayoutReady, markListLayoutReady, onListLoad } = useListLayoutReadiness({
    listRef,
    dataKey,
    rowCount: presentedRows.length,
    syncViewport: syncViewportAndRead,
  });

  const { onSend: onTrackedSend, isTailReleased } = useLateUnreadDivider({
    listRef,
    rows: presentedRows,
    enabled: lateUnreadDivider,
    listLayoutReady,
    modeRef,
    dispatchMode,
    dataKey,
    onSend: composer.onSend,
  });
  const onMeasuredSend = useSendAndFollowTail({
    onSend: onTrackedSend,
    isEditing,
    isAtTail: !showJumpToLatest,
    scrollToEnd: scrollMessageToEnd,
  });

  const { onScrollBeginDrag, onFirstVisibleItemChanged, onItemSizeChanged } = useListItemEvents({
    dispatchMode,
    onUserScroll,
    onListEvent,
    markListLayoutReady,
    rememberDate,
    reportLandingMetrics,
    reportVisible,
    recordItemSizeChanged,
  });

  const renderItem = useConversationListRenderItem({
    surface,
    rows: presentedRows,
    onRowEvent,
    onToggleExpand,
  });

  const listProps = useMemo(
    () =>
      legendListProps({
        state,
        surface,
        target,
        rows: presentedRows,
        shouldRestorePosition: restore,
        isTailReleased,
      }),
    [state, surface, target, presentedRows, restore, isTailReleased],
  );
  const listReadyToMount = canMountConversationList(target, state.status, presentedRows);

  const { showSkeleton, showEmpty } = listChromeFor(
    state.status,
    presentedRows.length,
    listLayoutReady,
  );
  useOpenListTelemetry({
    surface,
    rows: presentedRows,
    target,
    dataKey,
    showSkeleton,
    listLayoutReady,
    trackUnread,
  });
  const composerHeld = showSkeleton && !composesOffline;
  const tapDismiss = useListHolds(freeze, frozen, composerHeld, surface.kind !== 'channel');
  return (
    <ChatRenderProvider value={renderTokens}>
      <View className='flex-1 bg-chat-screen'>
        <FloatingDateHeader date={floatingDate} />
        <View className={listShellClass(surface.kind)}>
          {/* v2 keeps the composer under an open error; only the list gives way. */}
          {isErrorVisible(state) ? (
            <ConversationListError
              failure={state.failure}
              onRetry={(): void => onListEvent({ type: 'retry' })}
              onOpenLatest={onOpenLatest}
              composerReserve={composerReserve}
            />
          ) : (
            <>
              <KeyboardGestureArea
                interpolator={CHAT_KEYBOARD_GESTURE_INTERPOLATOR}
                offset={CHAT_KEYBOARD_GESTURE_OFFSET}
                style={LIST_STYLE}
              >
                {listReadyToMount ? (
                  <KeyboardAwareLegendList
                    ref={listRef}
                    {...listProps}
                    renderItem={renderItem}
                    keyboardShouldPersistTaps={CHAT_KEYBOARD_SHOULD_PERSIST_TAPS}
                    keyboardOffset={keyboardGeometry.listOffset}
                    freeze={freeze}
                    {...tapDismiss}
                    onStartReached={onStartReached}
                    onEndReached={(): void => onPaginate('newer')}
                    onScroll={syncViewportAndRead}
                    onScrollBeginDrag={onScrollBeginDrag}
                    onLoad={onListLoad}
                    onFirstVisibleItemChanged={onFirstVisibleItemChanged}
                    contentInsetEndAdjustment={composerReserve}
                    onItemSizeChanged={onItemSizeChanged}
                    {...(showOlderShimmer ? { ListHeaderComponent: ConversationSkeleton } : {})}
                    style={LIST_STYLE}
                  />
                ) : null}
              </KeyboardGestureArea>
              <ConversationListCover
                showSkeleton={showSkeleton}
                showEmpty={showEmpty}
                skeletonCount={surface.kind === 'channel' ? 4 : 5}
                composerReserve={composerReserve}
              />
            </>
          )}
        </View>
        <ConversationListDock
          showJumpToLatest={showJumpToLatest && !isErrorVisible(state)}
          composerReserve={composerReserve}
          onJumpToLatest={onJumpToLatest}
          composer={composerHeld ? { ...composer, disabled: true } : composer}
          composerRef={composerRef}
          onComposerLayout={onComposerLayout}
          onMeasuredSend={onMeasuredSend}
        />
      </View>
    </ChatRenderProvider>
  );
}
