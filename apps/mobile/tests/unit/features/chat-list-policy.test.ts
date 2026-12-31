import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MessageType, serializeInitialMessageMd } from '@xyne/shared';

import {
  findTargetRowIndex,
  type ChatRow,
} from '@/src/features/chat/v2/components/chat/chat-list-rows';
import {
  areChatRowsEqual,
  cachedChatGroupKey,
  stableChatMessageRun,
  withChatRowNeighbours,
  withNeighbourRedraws,
  type ChatListRow,
  dedupeAndSortChatConversations,
  getDuplicateChatConversationIds,
  getDuplicateChatRowIds,
  getChatRowItemType,
  isMessageForMember,
  resolveChatInitialScrollMode,
  shouldAllowChatPagination,
  shouldRestoreAnchoredOpenPosition,
  shouldPromoteLatestTailForOpen,
  shouldSuspendVisibleContentAnchoringForTailOpen,
  shouldRestoreThreadVisiblePosition,
  shouldKeepThreadLandingScroll,
  resolveAnchorLandingPass,
  areChatViewportAnchorsEqual,
  shouldHoldChatComposer,
  shouldConcealChatListForOpenIdentity,
  getLatestPendingConversationId,
  overlaySessionSendRow,
  resolveLocalSendTailTransition,
  selectChatListFetchedRows,
  selectChatListWindowWithLatest,
  shouldFollowChatListTail,
  shouldReleaseSessionSendOverlay,
  shouldSkipChatListRestoreForLocalSend,
  shouldRetrySendScrollUntilReady,
  MAX_SEND_SCROLL_READY_FRAMES,
} from '@/src/features/chat/v2/components/chat/chat-list-policy';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

const createMessageRow = (paint: ChatPaintRow): ChatRow => ({
  type: 'message',
  id: paint.conversationId,
  paint,
});

describe('chat list policy', () => {
  it('keeps the initial landing mode independent from later pagination changes', () => {
    assert.equal(
      resolveChatInitialScrollMode({
        hasRows: true,
        hasRouteAnchor: true,
        hasTarget: true,
        targetIsAtTail: true,
        shouldAnchorToUnreadBoundary: false,
        unreadPlacement: 'none',
      }),
      'tail',
    );
    assert.equal(
      resolveChatInitialScrollMode({
        hasRows: true,
        hasRouteAnchor: true,
        hasTarget: true,
        targetIsAtTail: false,
        shouldAnchorToUnreadBoundary: false,
        unreadPlacement: 'none',
      }),
      'target',
    );
    assert.equal(
      resolveChatInitialScrollMode({
        hasRows: true,
        hasRouteAnchor: false,
        hasTarget: false,
        targetIsAtTail: false,
        shouldAnchorToUnreadBoundary: true,
        unreadPlacement: 'divider',
      }),
      'unread',
    );
    assert.equal(
      resolveChatInitialScrollMode({
        hasRows: true,
        hasRouteAnchor: false,
        hasTarget: false,
        targetIsAtTail: false,
        shouldAnchorToUnreadBoundary: true,
        unreadPlacement: 'none',
      }),
      'tail',
    );
    assert.equal(
      resolveChatInitialScrollMode({
        hasRows: true,
        hasRouteAnchor: false,
        hasTarget: false,
        targetIsAtTail: false,
        shouldAnchorToUnreadBoundary: true,
        unreadPlacement: 'pending',
      }),
      null,
    );
  });

  it('falls back to the conversation row when the linked message is not the root row', () => {
    assert.equal(
      findTargetRowIndex(
        {
          byConversationId: new Map([['conversation-1', 4]]),
          byMessageId: new Map([['root-message-1', 4]]),
        },
        'conversation-1',
        'reply-message-1',
      ),
      4,
    );
  });

  it('promotes the latest tail only for unanchored direct opens', () => {
    assert.equal(
      shouldPromoteLatestTailForOpen({ hasPriorityMessageOpen: false, hasRouteAnchor: false }),
      true,
    );
    assert.equal(
      shouldPromoteLatestTailForOpen({ hasPriorityMessageOpen: true, hasRouteAnchor: false }),
      false,
    );
    assert.equal(
      shouldPromoteLatestTailForOpen({ hasPriorityMessageOpen: false, hasRouteAnchor: true }),
      false,
    );
  });

  it('keeps data-change MVCP active for an anchored open until user scrolls', () => {
    assert.equal(
      shouldRestoreAnchoredOpenPosition({
        hasRequestedAnchor: false,
        didUserScroll: false,
      }),
      false,
    );
    assert.equal(
      shouldRestoreAnchoredOpenPosition({
        hasRequestedAnchor: true,
        didUserScroll: false,
      }),
      true,
    );
    assert.equal(
      shouldRestoreAnchoredOpenPosition({
        hasRequestedAnchor: true,
        didUserScroll: true,
      }),
      false,
    );
  });

  it('dedupes viewport anchors by conversation, cursor, and direction', () => {
    const backward = {
      conversationId: 'conversation',
      createdAt: 100,
      direction: 'backward' as const,
    };
    assert.equal(areChatViewportAnchorsEqual(backward, { ...backward }), true);
    assert.equal(
      areChatViewportAnchorsEqual(backward, { ...backward, direction: 'forward' }),
      false,
    );
    assert.equal(areChatViewportAnchorsEqual(backward, { ...backward, createdAt: 101 }), false);
    assert.equal(areChatViewportAnchorsEqual(null, null), true);
    assert.equal(areChatViewportAnchorsEqual(null, backward), false);
  });

  it('only paginates after user scroll with a visible window', () => {
    assert.equal(
      shouldAllowChatPagination({ didUserScroll: false, hasMore: true, displayRowCount: 10 }),
      false,
    );
    assert.equal(
      shouldAllowChatPagination({ didUserScroll: true, hasMore: false, displayRowCount: 10 }),
      false,
    );
    assert.equal(
      shouldAllowChatPagination({ didUserScroll: true, hasMore: true, displayRowCount: 0 }),
      false,
    );
    assert.equal(
      shouldAllowChatPagination({ didUserScroll: true, hasMore: true, displayRowCount: 10 }),
      true,
    );
  });

  it('suspends visible-position anchoring while an unscrolled direct tail owns the viewport', () => {
    assert.equal(
      shouldSuspendVisibleContentAnchoringForTailOpen({
        shouldPromoteLatestTail: true,
        shouldMaintainTail: true,
        didUserScroll: false,
      }),
      true,
    );
    assert.equal(
      shouldSuspendVisibleContentAnchoringForTailOpen({
        shouldPromoteLatestTail: false,
        shouldMaintainTail: true,
        didUserScroll: false,
      }),
      false,
    );
    assert.equal(
      shouldSuspendVisibleContentAnchoringForTailOpen({
        shouldPromoteLatestTail: true,
        shouldMaintainTail: true,
        didUserScroll: true,
      }),
      false,
    );
    assert.equal(
      shouldSuspendVisibleContentAnchoringForTailOpen({
        shouldPromoteLatestTail: true,
        shouldMaintainTail: false,
        didUserScroll: false,
      }),
      false,
    );
  });

  it('holds an unscrolled activity land, and follows the tail after a send', () => {
    assert.equal(
      shouldRestoreThreadVisiblePosition({
        hasRouteAnchor: true,
        didUserScroll: false,
        isFollowingTail: true,
      }),
      false,
    );
    assert.equal(
      shouldRestoreThreadVisiblePosition({
        hasRouteAnchor: true,
        didUserScroll: false,
        isFollowingTail: false,
      }),
      true,
    );
    assert.equal(
      shouldRestoreThreadVisiblePosition({
        hasRouteAnchor: false,
        didUserScroll: false,
        isFollowingTail: true,
      }),
      false,
    );
    assert.equal(
      shouldRestoreThreadVisiblePosition({
        hasRouteAnchor: false,
        didUserScroll: false,
        isFollowingTail: false,
      }),
      false,
    );
    assert.equal(
      shouldRestoreThreadVisiblePosition({
        hasRouteAnchor: true,
        didUserScroll: true,
        isFollowingTail: false,
      }),
      true,
    );
  });

  it('does not re-run thread landing after a send or a confirmed land', () => {
    assert.equal(
      shouldKeepThreadLandingScroll({
        hasRouteMessageId: true,
        didUserScroll: false,
        isFollowingTail: false,
        isLandingConfirmed: false,
      }),
      true,
    );
    assert.equal(
      shouldKeepThreadLandingScroll({
        hasRouteMessageId: true,
        didUserScroll: false,
        isFollowingTail: true,
        isLandingConfirmed: false,
      }),
      false,
    );
    assert.equal(
      shouldKeepThreadLandingScroll({
        hasRouteMessageId: true,
        didUserScroll: false,
        isFollowingTail: false,
        isLandingConfirmed: true,
      }),
      false,
    );
    assert.equal(
      shouldKeepThreadLandingScroll({
        hasRouteMessageId: true,
        didUserScroll: true,
        isFollowingTail: false,
        isLandingConfirmed: false,
      }),
      false,
    );
  });

  it('does not treat an unmeasured activity land as missing, then accepts the row', () => {
    assert.equal(
      resolveAnchorLandingPass({
        isTargetVisible: false,
        isListReady: false,
        passes: 20,
      }),
      'accept',
    );
    assert.equal(
      resolveAnchorLandingPass({
        isTargetVisible: false,
        isListReady: false,
        passes: 0,
      }),
      'wait',
    );
    assert.equal(
      resolveAnchorLandingPass({
        isTargetVisible: true,
        isListReady: true,
        passes: 0,
      }),
      'confirm',
    );
    assert.equal(
      resolveAnchorLandingPass({
        isTargetVisible: false,
        isListReady: true,
        passes: 0,
      }),
      'retry',
    );
    assert.equal(
      resolveAnchorLandingPass({
        isTargetVisible: false,
        isListReady: true,
        passes: 8,
      }),
      'accept',
    );
  });

  it('holds the composer only while shimmer is showing, and never on a terminal error', () => {
    assert.equal(
      shouldHoldChatComposer({
        shouldShowOpenPlaceholder: true,
        hasTerminalOpenError: false,
      }),
      true,
    );
    assert.equal(
      shouldHoldChatComposer({
        shouldShowOpenPlaceholder: false,
        hasTerminalOpenError: false,
      }),
      false,
    );
    assert.equal(
      shouldHoldChatComposer({
        shouldShowOpenPlaceholder: true,
        hasTerminalOpenError: true,
      }),
      false,
    );
    assert.equal(
      shouldHoldChatComposer({
        shouldShowOpenPlaceholder: false,
        hasTerminalOpenError: true,
      }),
      false,
    );
  });

  it('preserves unchanged message rows that wrap the same immutable paint object', () => {
    const paint = { conversationId: 'conversation' } as ChatPaintRow;
    assert.equal(areChatRowsEqual(createMessageRow(paint), createMessageRow(paint)), true);
  });

  it('refreshes a message row when its paint object changes', () => {
    const previous = { conversationId: 'conversation' } as ChatPaintRow;
    const next = { conversationId: 'conversation' } as ChatPaintRow;
    assert.equal(areChatRowsEqual(createMessageRow(previous), createMessageRow(next)), false);
  });

  it('keeps attachment messages in a stable semantic recycling pool', () => {
    const mediaRow = createMessageRow({
      conversationId: 'media-conversation',
      estimatedHeight: 320,
      mediaPlaceholder: { mediaKind: 'image' },
      rowType: 'media',
    } as unknown as ChatPaintRow);

    assert.equal(getChatRowItemType(mediaRow), 'media');
  });

  it('keeps emoji and Read more bodies in their own recycling pools', () => {
    const emojiRow = createMessageRow({
      conversationId: 'emoji-conversation',
      rowType: 'message',
      body: { customEmojiIds: ['wave'] },
      collapse: { isCollapsible: false },
    } as unknown as ChatPaintRow);
    const collapseRow = createMessageRow({
      conversationId: 'collapse-conversation',
      rowType: 'message',
      body: { customEmojiIds: [] },
      collapse: { isCollapsible: true, collapsedLines: 12 },
    } as unknown as ChatPaintRow);
    const plainRow = createMessageRow({
      conversationId: 'plain-conversation',
      rowType: 'message',
      body: { customEmojiIds: [] },
      collapse: { isCollapsible: false },
    } as unknown as ChatPaintRow);

    assert.equal(getChatRowItemType(emojiRow), 'message-emoji');
    assert.equal(getChatRowItemType(collapseRow), 'message-collapse');
    assert.equal(getChatRowItemType(plainRow), 'message');
  });

  it('detects duplicate render keys before they reach the recycled list', () => {
    const row = createMessageRow({ conversationId: 'duplicate' } as ChatPaintRow);
    assert.deepEqual(getDuplicateChatRowIds([row, row]), ['duplicate']);
  });

  it('dedupes mobile conversation input by render key and explicitly keeps the server row', () => {
    const serverRow = { conversationId: 'same', createdAt: 200, source: 'server' };
    const pendingRow = {
      conversationId: 'same',
      createdAt: 200,
      source: 'pending',
      initial_message_md: serializeInitialMessageMd({
        messageId: 'message-same',
        conversationId: 'same',
        senderId: 'sender',
        content: 'pending',
        msgType: MessageType.USER,
        hasAttachment: false,
        edited: false,
        isDeleted: false,
        showInChannel: false,
        visibleTo: null,
        createdAt: 200,
        metadata: null,
        nudgeCount: null,
        isSent: false,
        reactions_md: null,
        link_preview_md: null,
        childConversationId: null,
      }),
    };
    const earlierRow = { conversationId: 'earlier', createdAt: 100, source: 'server' };

    const normalized = dedupeAndSortChatConversations([pendingRow, serverRow, earlierRow]);

    assert.deepEqual(
      normalized.map(row => row.conversationId),
      ['earlier', 'same'],
    );
    assert.equal(normalized[1], serverRow);
    assert.deepEqual(getDuplicateChatConversationIds([serverRow, pendingRow]), ['same']);
  });

  it('never conceals an already revealed list for the same open identity', () => {
    assert.equal(
      shouldConcealChatListForOpenIdentity({
        identityKey: 'channel-a',
        revealedIdentityKey: 'channel-a',
        shouldBlockListReveal: true,
        shouldWaitForRevealSettle: true,
      }),
      false,
    );
  });

  it('applies the reveal gate again when the open identity changes', () => {
    assert.equal(
      shouldConcealChatListForOpenIdentity({
        identityKey: 'channel-b',
        revealedIdentityKey: 'channel-a',
        shouldBlockListReveal: true,
        shouldWaitForRevealSettle: false,
      }),
      true,
    );
  });

  it('picks the newest pending conversation as the send tail', () => {
    assert.equal(getLatestPendingConversationId([]), null);
    assert.equal(
      getLatestPendingConversationId([
        { conversationId: 'older', timestamp: 10 },
        { conversationId: 'newer', timestamp: 20 },
        { conversationId: 'same-time', timestamp: 20 },
      ]),
      'same-time',
    );
  });

  it('claims the tail only for a newer in-session send, not leftover pending', () => {
    assert.equal(
      resolveLocalSendTailTransition({
        hasObserved: false,
        previousId: null,
        previousTimestamp: 0,
        nextId: 'leftover',
        nextTimestamp: 10,
      }),
      'observe',
    );
    assert.equal(
      resolveLocalSendTailTransition({
        hasObserved: true,
        previousId: null,
        previousTimestamp: 0,
        nextId: 'sent',
        nextTimestamp: 20,
      }),
      'claim',
    );
    assert.equal(
      resolveLocalSendTailTransition({
        hasObserved: true,
        previousId: 'sent',
        previousTimestamp: 20,
        nextId: 'sent',
        nextTimestamp: 20,
      }),
      'ignore',
    );
    assert.equal(
      resolveLocalSendTailTransition({
        hasObserved: true,
        previousId: 'sent',
        previousTimestamp: 20,
        nextId: null,
        nextTimestamp: 0,
      }),
      'release',
    );
    assert.equal(
      resolveLocalSendTailTransition({
        hasObserved: true,
        previousId: 'sent',
        previousTimestamp: 20,
        nextId: 'older-failed',
        nextTimestamp: 10,
      }),
      'observe',
    );
    assert.equal(
      resolveLocalSendTailTransition({
        hasObserved: true,
        previousId: 'first',
        previousTimestamp: 20,
        nextId: 'second',
        nextTimestamp: 21,
      }),
      'claim',
    );
  });

  it('stops unioning cache rows once the live window is authoritative', () => {
    const cacheRows = [
      { conversationId: 'kept', createdAt: 1 },
      { conversationId: 'deleted', createdAt: 2 },
    ];
    const liveRows = [{ conversationId: 'kept', createdAt: 1 }];
    assert.deepEqual(
      selectChatListFetchedRows({
        cacheRows,
        liveRows,
        isLiveWindowAuthoritative: false,
      }).map(row => row.conversationId),
      ['kept', 'deleted'],
    );
    assert.deepEqual(
      selectChatListFetchedRows({
        cacheRows,
        liveRows,
        isLiveWindowAuthoritative: true,
      }).map(row => row.conversationId),
      ['kept'],
    );
  });

  it('releases a session-send overlay after that row has been seen live and then deleted', () => {
    assert.equal(
      shouldReleaseSessionSendOverlay({
        isLiveWindowAuthoritative: true,
        wasSeenInLiveWindow: true,
        isPresentInLiveWindow: false,
      }),
      true,
    );
    assert.equal(
      shouldReleaseSessionSendOverlay({
        isLiveWindowAuthoritative: true,
        wasSeenInLiveWindow: false,
        isPresentInLiveWindow: false,
      }),
      false,
    );
  });

  it('paints the queued latest tail after a local send without a shared commit API', () => {
    const fetched = [
      { conversationId: 'old-1', createdAt: 1 },
      { conversationId: 'old-2', createdAt: 2 },
    ];
    const latest = [
      { conversationId: 'new-1', createdAt: 100 },
      { conversationId: 'sent', createdAt: 102 },
    ];
    assert.deepEqual(
      selectChatListWindowWithLatest({
        fetched,
        latest,
        shouldPromoteLatest: false,
      }).map(row => row.conversationId),
      ['old-1', 'old-2'],
    );
    assert.deepEqual(
      selectChatListWindowWithLatest({
        fetched,
        latest,
        shouldPromoteLatest: true,
      }).map(row => row.conversationId),
      ['new-1', 'sent'],
    );
    assert.deepEqual(
      overlaySessionSendRow(fetched, { conversationId: 'sent', createdAt: 102 }).map(
        row => row.conversationId,
      ),
      ['old-1', 'old-2', 'sent'],
    );
  });

  it('follows the tail after a local send, then drops it once the user leaves the tail', () => {
    assert.equal(
      shouldFollowChatListTail({
        shouldMaintainTail: true,
        localSendOwnsTail: true,
        shouldAnchorToUnreadBoundary: true,
        hasRequestedAnchor: true,
      }),
      true,
    );
    assert.equal(
      shouldFollowChatListTail({
        shouldMaintainTail: false,
        localSendOwnsTail: true,
        shouldAnchorToUnreadBoundary: false,
        hasRequestedAnchor: false,
      }),
      false,
    );
    assert.equal(
      shouldFollowChatListTail({
        shouldMaintainTail: true,
        localSendOwnsTail: false,
        shouldAnchorToUnreadBoundary: true,
        hasRequestedAnchor: false,
      }),
      false,
    );
    assert.equal(
      shouldFollowChatListTail({
        shouldMaintainTail: true,
        localSendOwnsTail: false,
        shouldAnchorToUnreadBoundary: false,
        hasRequestedAnchor: false,
      }),
      true,
    );
  });

  it('skips MVCP for a local send only while the list is still following the tail', () => {
    assert.equal(
      shouldSkipChatListRestoreForLocalSend({
        localSendOwnsTail: true,
        shouldMaintainTail: true,
      }),
      true,
    );
    assert.equal(
      shouldSkipChatListRestoreForLocalSend({
        localSendOwnsTail: true,
        shouldMaintainTail: false,
      }),
      false,
    );
    assert.equal(
      shouldSkipChatListRestoreForLocalSend({
        localSendOwnsTail: false,
        shouldMaintainTail: true,
      }),
      false,
    );
  });

  it('retries send-scroll until the painted row exists, then stops', () => {
    assert.equal(shouldRetrySendScrollUntilReady(false, 0), true);
    assert.equal(shouldRetrySendScrollUntilReady(true, 0), false);
    assert.equal(shouldRetrySendScrollUntilReady(false, MAX_SEND_SCROLL_READY_FRAMES), false);
    assert.equal(shouldRetrySendScrollUntilReady(false, MAX_SEND_SCROLL_READY_FRAMES - 1), true);
  });
});

describe('chat row neighbours', () => {
  const paint = (id: string, overrides: Partial<ChatPaintRow> = {}): ChatPaintRow =>
    ({
      conversationId: id,
      senderPaintModel: { senderId: 'ana' },
      rowKind: 'OTHER_USER',
      createdAt: 1000,
      isDeleted: false,
      replyCount: 0,
      reactionSummaryCount: 0,
      ...overrides,
    }) as unknown as ChatPaintRow;
  const NO_CONVERSATIONS = new Map();
  const neighboursOf = (rows: ChatRow[]): ChatListRow[] =>
    withChatRowNeighbours(rows, NO_CONVERSATIONS);

  it('gives a message row under another message row that row, and leaves others as they are', () => {
    const above = paint('a');
    const a = createMessageRow(above);
    const b = createMessageRow(paint('b'));
    const date: ChatRow = { type: 'date', id: 'date', date: 0 };
    const [first, second, third] = neighboursOf([a, b, date]);
    assert.equal(first, a);
    assert.equal(second?.neighbour?.paint, above);
    assert.equal(third, date);
  });

  it('keeps the row and its neighbour while the row above changes in no way grouping reads', () => {
    const b = createMessageRow(paint('b'));
    const [, before] = neighboursOf([createMessageRow(paint('a')), b]);
    // A reaction above makes a new paint object with the same grouping facts.
    const [, after] = neighboursOf([
      createMessageRow(paint('a', { reactionSummaryCount: 1 } as Partial<ChatPaintRow>)),
      b,
    ]);
    assert.equal(after, before);
    assert.equal(areChatRowsEqual(before as ChatListRow, after as ChatListRow), true);
  });

  it('redraws a row whose row above is a different message or groups differently', () => {
    const b = createMessageRow(paint('b'));
    const [, before] = neighboursOf([createMessageRow(paint('a')), b]);
    const [, inserted] = neighboursOf([createMessageRow(paint('x')), b]);
    const [, otherSender] = neighboursOf([
      createMessageRow(
        paint('a', { senderPaintModel: { senderId: 'bo' } } as Partial<ChatPaintRow>),
      ),
      b,
    ]);
    const [, deleted] = neighboursOf([createMessageRow(paint('a', { isDeleted: true })), b]);
    const [alone] = neighboursOf([b]);
    for (const next of [inserted, otherSender, deleted, alone]) {
      assert.equal(areChatRowsEqual(before as ChatListRow, next as ChatListRow), false);
    }
  });

  it('redraws a row when the conversation above arrives or its first message changes', () => {
    const a = createMessageRow(paint('a'));
    const b = createMessageRow(paint('b'));
    const [, unhydrated] = neighboursOf([a, b]);
    const conversation = (md: string) =>
      new Map([['a', { conversationId: 'a', initial_message_md: md }]]) as unknown as Map<
        string,
        never
      >;
    const [, hydrated] = withChatRowNeighbours([a, b], conversation('one'));
    const [, same] = withChatRowNeighbours([a, b], conversation('one'));
    const [, edited] = withChatRowNeighbours([a, b], conversation('two'));
    assert.notEqual(hydrated, unhydrated);
    assert.equal(same, hydrated);
    assert.notEqual(edited, hydrated);
  });

  it('gives a thread item a new object only when the message above changes as grouping reads', () => {
    const root = { id: 'root' };
    const reply = { id: 'reply' };
    const items = [root, reply];
    const redraws = (above: ChatPaintRow): object[] =>
      withNeighbourRedraws(items, index =>
        index === 0 ? { paint: above, conversation: undefined } : undefined,
      );
    const [firstRoot, first] = redraws(paint('a'));
    assert.equal(firstRoot, root);
    assert.equal(first, reply);
    // A reaction above keeps the item; a deleted message above redraws it, once.
    assert.equal(
      redraws(paint('a', { reactionSummaryCount: 1 } as Partial<ChatPaintRow>))[1],
      reply,
    );
    const deleted = redraws(paint('a', { isDeleted: true }))[1];
    assert.notEqual(deleted, reply);
    assert.deepEqual(deleted, reply);
    assert.equal(redraws(paint('a', { isDeleted: true }))[1], deleted);
  });

  it('caches a group key per paint row and conversation', () => {
    let calls = 0;
    const groupKey = (): string => {
      calls += 1;
      return 'joins';
    };
    const row = paint('a');
    assert.equal(cachedChatGroupKey(groupKey, row, undefined), 'joins');
    assert.equal(cachedChatGroupKey(groupKey, row, undefined), 'joins');
    assert.equal(calls, 1);
  });

  it('keeps a run object while its members are the same rows', () => {
    const a = paint('a');
    const b = paint('b');
    const run = stableChatMessageRun(
      a,
      [
        { paint: a, conversation: undefined },
        { paint: b, conversation: undefined },
      ],
      0,
    );
    const again = stableChatMessageRun(
      a,
      [
        { paint: a, conversation: undefined },
        { paint: b, conversation: undefined },
      ],
      0,
    );
    const grown = stableChatMessageRun(
      a,
      [
        { paint: a, conversation: undefined },
        { paint: b, conversation: undefined },
        { paint: paint('c'), conversation: undefined },
      ],
      0,
    );
    assert.equal(again, run);
    assert.notEqual(grown, run);
  });
});

describe('isMessageForMember', () => {
  const conversation = (visibleTo: string | null): { ['initial_message_md']: string | null } => ({
    ['initial_message_md']: serializeInitialMessageMd({
      messageId: 'm1',
      conversationId: 'c1',
      senderId: 'u2',
      content: `for ${visibleTo}`,
      msgType: MessageType.SYSTEM,
      hasAttachment: false,
      edited: false,
      isDeleted: false,
      showInChannel: false,
      visibleTo,
      createdAt: 1,
      isSent: true,
    }),
  });

  it('is true for a message to everyone, even before the member is known', () => {
    assert.equal(isMessageForMember(conversation(null), 'me'), true);
    assert.equal(isMessageForMember(conversation(null), undefined), true);
    assert.equal(isMessageForMember({ ['initial_message_md']: null }, 'me'), true);
  });

  it('is true for a private message only for the member it is meant for', () => {
    assert.equal(isMessageForMember(conversation('me'), 'me'), true);
    assert.equal(isMessageForMember(conversation('other'), 'me'), false);
    assert.equal(isMessageForMember(conversation('me'), undefined), false);
  });

  it('reads it from a thread message too', () => {
    assert.equal(isMessageForMember({ visibleTo: 'other' }, 'me'), false);
    assert.equal(isMessageForMember({ visibleTo: 'me' }, 'me'), true);
  });
});
