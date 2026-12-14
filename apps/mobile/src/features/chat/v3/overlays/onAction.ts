import type { Zero } from '@rocicorp/zero';
import { BookmarkEntityType, isForwardedMessageXml, parseForwardedMessageXml } from '@xyne/shared';
import { stateMachineActor } from '@xyne/shared/machines';

import type { ChatInputEditingMessage } from '@/src/components/input-composer/input-composer.types';
import { composerHtmlToPlainText } from '@/src/components/input-composer/utils/conversation-input.utils';
import { isMarkdownMessageBody, markdownToMessageCopy } from '@/src/utils/markdownMessageCopy';
import { mutators } from '@/src/zero/mutators';
import { currentChatDb } from '../local/chatDb';
import type { ChatDb } from '../local/db/open';
import { mirrorUnread } from '../local/directory/mirror';
import { mutateLocalFirst } from '../local/mutations/localFirst';
import { pinPlan } from '../local/mutations/plans';
import { enqueueOp, journalOp } from '../local/ops/enqueue';
import type { MessageRowModel } from '../model/chatRow.types';
import { channelHtmlToPlainText } from '../model/messageCopy';
import type { MessageActionId } from './actionVisibility';

export type ActionTarget = {
  messageId: string | null;
  conversationId: string;
  channelId: string;
  html: string;
  isForwarded: boolean;
  isBookmarked: boolean;
  /** Before the action; a pin records the state it asks for. */
  isPinned?: boolean;
  threadId?: string;
};

export const actionTargetForModel = (
  model: MessageRowModel,
  html: string,
  threadId?: string,
): ActionTarget => ({
  messageId: model.messageId,
  conversationId: model.conversationId,
  channelId: model.channelId,
  html,
  isForwarded: model.messageType === 'FORWARDED' || isForwardedMessageXml(html),
  isBookmarked: model.isBookmarked,
  isPinned: model.isPinned,
  ...(threadId ? { threadId } : {}),
});

export type OnActionDeps = {
  zero: Zero;
  createId: () => string;
  now: () => number;
  retryPending: () => void;
  deletePending: () => void;
  pushThread: (channelId: string, conversationId: string) => void;
  copyText: (plain: string, html: string) => void;
  copyLink: () => void;
  copyImage: () => void;
  startCall: (channelId: string) => void;
  confirmDelete: (onConfirm: () => void) => void;
  fail: (title: string, message: string) => void;
  deleteSent: () => void;
  deleteFailed: () => void;
  /** The chat database whose rows pin and delete change first; the open one when omitted. */
  db?: ChatDb | null;
  onEditInChat?: (payload: ChatInputEditingMessage) => void;
  onForward?: () => void;
  onRemind?: () => void;
  onBeforeMarkUnread?: () => void;
  onMarkUnreadFailure?: () => void;
};

const runMutate = (run: () => unknown, onFail: () => void): void =>
  mutateLocalFirst(null, null, run, { onFail });

const dbOf = (deps: OnActionDeps): ChatDb | null =>
  deps.db === undefined ? currentChatDb() : deps.db;

export const onAction = (
  deps: OnActionDeps,
  id: MessageActionId,
  target: ActionTarget,
  isThread: boolean,
): void => {
  const messageId = target.messageId;
  if (id === 'pending-retry') {
    deps.retryPending();
    return;
  }
  if (id === 'pending-delete') {
    deps.deletePending();
    return;
  }
  if (id === 'reply-in-thread') {
    deps.pushThread(target.channelId, target.conversationId);
    return;
  }
  if (id === 'send-to-channel' && messageId) {
    runMutate(
      () =>
        deps.zero.mutate(
          mutators.messages.updateShowInChannel({
            messageId,
            showInChannel: true,
            childConversationId: deps.createId(),
            timestamp: deps.now(),
          }),
        ),
      () => deps.fail('Failed to send to channel', 'Please try again.'),
    );
    return;
  }
  if (id === 'edit-in-chat' && messageId) {
    const forwarded = parseForwardedMessageXml(target.html);
    deps.onEditInChat?.({
      messageId,
      conversationId: target.conversationId,
      channelId: target.channelId,
      content:
        target.isForwarded || forwarded !== null ? (forwarded?.optionalText ?? '') : target.html,
    });
    return;
  }
  if (id === 'copy-message') {
    const body = parseForwardedMessageXml(target.html)?.content ?? target.html;
    // Agent/bot responses are stored as markdown; convert so paste keeps formatting.
    const markdownCopy = isMarkdownMessageBody(body) ? markdownToMessageCopy(body) : null;
    const html = markdownCopy?.storedHtml ?? body;
    const plain = (
      markdownCopy?.plainText ??
      (isThread ? composerHtmlToPlainText(body) : channelHtmlToPlainText(body))
    ).trim();
    if (plain) {
      deps.copyText(plain, html);
    }
    return;
  }
  if (id === 'copy-link') {
    deps.copyLink();
    return;
  }
  if (id === 'forward-message') {
    deps.onForward?.();
    return;
  }
  if (id === 'copy-image') {
    deps.copyImage();
    return;
  }
  if (id === 'pin') {
    const db = dbOf(deps);
    // Queued like an edit: Zero's own copy may not hold the conversation (offline since launch).
    if (db && target.isPinned !== undefined) {
      const { channelId, conversationId } = target;
      enqueueOp(
        db,
        { kind: 'pin', channelId, conversationId, pinned: !target.isPinned },
        { onFail: (): void => undefined },
      );
      return;
    }
    mutateLocalFirst(
      db,
      pinPlan(target.channelId, target.conversationId),
      () =>
        deps.zero.mutate(
          mutators.conversations.togglePin({ conversationId: target.conversationId }),
        ),
      { onFail: (): void => undefined },
    );
    return;
  }
  if (id === 'bookmark' && messageId) {
    const timestamp = deps.now();
    if (target.isBookmarked) {
      void journalOp(
        dbOf(deps),
        { kind: 'bookmark', messageId, mode: 'remove', timestamp },
        deps.zero.mutate(
          mutators.bookmark.remove({
            entityId: messageId,
            entityType: BookmarkEntityType.MESSAGE,
            timestamp,
          }),
        ),
      );
    } else {
      const bookmarkId = deps.createId();
      void journalOp(
        dbOf(deps),
        { kind: 'bookmark', messageId, mode: 'add', bookmarkId, timestamp },
        deps.zero.mutate(
          mutators.bookmark.add({
            entityId: messageId,
            entityType: BookmarkEntityType.MESSAGE,
            bookmarkId,
            timestamp,
          }),
        ),
      );
    }
    return;
  }
  if (id === 'remind-me') {
    deps.onRemind?.();
    return;
  }
  if (id === 'start-call') {
    deps.startCall(target.channelId);
    return;
  }
  if (id === 'mark-as-unread' && messageId) {
    deps.onBeforeMarkUnread?.();
    const unread = {
      channelId: target.channelId,
      messageId,
      conversationId: isThread ? (target.threadId ?? target.conversationId) : target.conversationId,
      timestamp: deps.now(),
    };
    const onFail = (): void => {
      deps.onMarkUnreadFailure?.();
      deps.fail('Error', 'Could not mark as unread');
    };
    const db = dbOf(deps);
    if (db) {
      // Queued like a pin: sent once connected, with the rows its mutator reads loaded first, so
      // one made offline, or before Zero has loaded the chat, still lands after a restart.
      enqueueOp(db, { kind: 'unread', ...unread }, { onFail });
      // The chat list and the next open show it now, offline too; the server's row replaces it.
      void mirrorUnread(db, unread)
        .then(at => {
          if (at) {
            stateMachineActor.send({
              type: 'UPDATE_USER_CHANNEL_STATUS',
              channelId: unread.channelId,
              updates: { lastViewedAt: at.lastViewedAt, unreadCount: at.unreadCount },
            });
          }
        })
        .catch((error: unknown) => console.warn('[chat-local] mark-unread not shown:', error));
      return;
    }
    runMutate(() => deps.zero.mutate(mutators.channel.markChannelUnreadFrom(unread)), onFail);
    return;
  }
  if (id === 'delete' && messageId) {
    deps.confirmDelete((): void => {
      const db = dbOf(deps);
      const on = { onFail: deps.deleteFailed, onSent: deps.deleteSent };
      if (db) {
        enqueueOp(db, { kind: 'delete', channelId: target.channelId, messageId }, on);
        return;
      }
      mutateLocalFirst(
        null,
        null,
        () => deps.zero.mutate(mutators.messages.delete({ messageId })),
        on,
      );
    });
  }
};
