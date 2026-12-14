/* eslint-disable @typescript-eslint/naming-convention -- backend column names */
import { MessageType, parseInitialMessageMd } from '@xyne/shared';
import { buildRepliesMdFromMessages, isChatMessageType } from '@xyne/shared/zero/messageMetadata';

import {
  copiesOfMessage,
  copyOf,
  isThreadScope,
  rowsOf,
  type Change,
  type Copy,
  type Plan,
} from './patchStored';
import { messageEdit, pinToggle, reactionEdit, setField, tombstone } from './rowEdits';

const edits =
  (messageId: string, channelId: string | undefined, edit: (copy: Copy) => Copy['data']): Plan =>
  async exec =>
    (await copiesOfMessage(exec, messageId, channelId)).map(copy => ({ copy, next: edit(copy) }));

/** Reactions: `emoji` is the name the mutator receives (it decodes it). */
export const reactionPlan = (input: {
  channelId: string | undefined;
  messageId: string;
  emoji: string;
  userId: string;
  action: 'add' | 'remove';
}): Plan | null => {
  try {
    const emoji = decodeURIComponent(input.emoji); // the mutator throws on a bad one: nothing to show
    return edits(input.messageId, input.channelId, reactionEdit(emoji, input.userId, input.action));
  } catch {
    return null;
  }
};

export const editPlan = (channelId: string, messageId: string, content: string): Plan =>
  edits(messageId, channelId, messageEdit(content));

/** With `pinned`, the end state (safe to put back on a server row); without, a toggle. */
export const pinPlan =
  (channelId: string, conversationId: string, pinned?: boolean): Plan =>
  async exec => {
    const copy = await copyOf(exec, `c:${channelId}`, conversationId);
    return copy ? [{ copy, next: pinToggle(pinned)(copy) }] : [];
  };

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const hasTicket = (row: Copy | null): boolean =>
  typeof row?.data['ticket_md'] === 'string' && row.data['ticket_md'] !== '';

const typeOf = (copy: Copy): unknown =>
  isThreadScope(copy.scope)
    ? copy.data['msgType']
    : parseInitialMessageMd(String(copy.data['initial_message_md'] ?? ''))?.msgType;

/** What the root conversation row becomes when a reply goes: one reply fewer, its repliers rebuilt. */
const afterReplyGone = (root: Copy, others: readonly Copy[], initialId: unknown, chat: boolean) => {
  const counted = setField(root.data, 'replyCount', Math.max(0, num(root.data['replyCount']) - 1));
  if (!chat || others.length === 0) return counted;
  const remaining = others.map(r => ({
    messageId: r.id,
    senderId: String(r.data['senderId']),
    createdAt: r.createdAt,
    isDeleted: r.data['isDeleted'] === true,
    msgType: r.data['msgType'] as MessageType,
  }));
  return setField(counted, 'replies_md', buildRepliesMdFromMessages(remaining, String(initialId)));
};

/**
 * The `messages.delete` mutator's result on what is stored. A root message that has replies (or
 * a ticket) stays as a tombstone; any other message goes, with its channel copies, and a
 * conversation left without messages goes too. What is not stored is not guessed.
 */
export const deletePlan =
  (channelId: string, messageId: string): Plan =>
  async exec => {
    const copies = await copiesOfMessage(exec, messageId, channelId);
    const first = copies[0];
    if (!first) return [];
    const convId = isThreadScope(first.scope)
      ? first.scope.split(':')[2]
      : parseInitialMessageMd(String(first.data['initial_message_md'] ?? ''))?.conversationId;
    if (!convId) return [];
    const root = await copyOf(exec, `c:${channelId}`, convId);
    const thread = await rowsOf(exec, `t:${channelId}:${convId}`);
    const others = thread.filter(r => r.id !== messageId);
    const initialId = root?.data['initialMessageId'] ?? thread[0]?.id;
    const isInitial = initialId === messageId;
    const hasReplies = (thread.length > 0 ? others.length : num(root?.data['replyCount'])) > 0;
    const soft = isInitial && (hasReplies || hasTicket(root));
    const ghostRoot =
      others.length === 1 && others[0]?.id === initialId && others[0]?.data['isDeleted'] === true;
    const dropsConversation = !soft && !hasTicket(root) && (isInitial || ghostRoot);
    const chat = isChatMessageType(typeOf(first) as MessageType);

    const changes: Change[] = [];
    for (const copy of copies) {
      if (copy.scope === root?.scope && copy.id === root.id) continue; // the conversation: below
      if (!isThreadScope(copy.scope)) {
        // The server keeps a channel copy that has a ticket.
        if (!hasTicket(copy)) changes.push({ copy, next: null });
      } else changes.push({ copy, next: soft ? tombstone(copy) : null });
    }
    if (root) {
      const next = dropsConversation
        ? null
        : soft
          ? tombstone(root)
          : afterReplyGone(root, others, initialId, chat);
      changes.push({ copy: root, next });
    }
    return changes;
  };
