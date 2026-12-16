import { parseInitialMessageMd } from '@xyne/shared';

import { conversationRefFor } from '../data/conversationRef';
import type { OpenIntent } from '../intent/openIntent.types';
import { currentChatDb } from './chatDb';
import { readChannel, readChannelUserStatus } from './directory/store';
import { scopeKey } from './scope';

/** `createdAt` of a stored message: a thread row by message id, a channel row by conversation or initial message id. */
export const storedMessageAt = (scope: string, messageId: string): number => {
  const db = currentChatDb();
  if (!db || !messageId) {
    return 0;
  }
  const sql = scope.startsWith('t:')
    ? 'SELECT createdAt FROM items WHERE scope=? AND id=? LIMIT 1'
    : 'SELECT createdAt FROM items WHERE scope=? AND id=? UNION ALL SELECT createdAt FROM items WHERE scope=? AND messageId=? LIMIT 1';
  const params = scope.startsWith('t:') ? [scope, messageId] : [scope, messageId, scope, messageId];
  try {
    return Number(db.read(sql, params)[0]?.['createdAt'] ?? 0);
  } catch {
    return 0;
  }
};

/** `createdAt` of the opened message when it is stored for this surface. */
export const localMessageCreatedAt = (intent: OpenIntent): number =>
  storedMessageAt(scopeKey(conversationRefFor(intent)), intent.hint.messageId ?? '');

/** `createdAt` of the newest stored row for the surface, or 0. */
export const localNewestCreatedAt = (intent: OpenIntent): number => {
  const db = currentChatDb();
  if (!db) {
    return 0;
  }
  try {
    const row = db.read('SELECT MAX(createdAt) AS at FROM items WHERE scope=?', [
      scopeKey(conversationRefFor(intent)),
    ])[0];
    return Number(row?.['at'] ?? 0);
  } catch {
    return 0;
  }
};

/** My stored read position in the channel, or null when none is stored. */
/** The stored channel's type (desk channels route differently); undefined when not stored. */
export const storedChannelType = (channelId: string): string | undefined => {
  const db = currentChatDb();
  if (!db) {
    return undefined;
  }
  try {
    return readChannel(db, channelId)?.type ?? undefined;
  } catch {
    return undefined;
  }
};

export const storedChannelStatus = (
  channelId: string,
): { lastViewedAt: number; lastViewedConversationId?: string; unreadCount: number } | null => {
  const db = currentChatDb();
  if (!db) {
    return null;
  }
  try {
    const status = readChannelUserStatus(db, channelId);
    return status
      ? {
          lastViewedAt: status.lastViewedAt,
          unreadCount: status.unreadCount,
          ...(status.lastViewedConversationId
            ? { lastViewedConversationId: status.lastViewedConversationId }
            : {}),
        }
      : null;
  } catch {
    return null;
  }
};

const readRow = (sql: string, params: unknown[]): Record<string, unknown> | null => {
  const db = currentChatDb();
  if (!db) {
    return null;
  }
  try {
    const json = db.read(sql, params)[0]?.['json'];
    return typeof json === 'string' ? (JSON.parse(json) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** A stored conversation of the channel, shaped like the server's `getConversationById`. */
export const storedConversation = (
  channelId: string,
  conversationId: string,
): Record<string, unknown> | null =>
  readRow('SELECT json FROM items WHERE scope=? AND id=? LIMIT 1', [
    `c:${channelId}`,
    conversationId,
  ]);

/**
 * A stored message shaped like the server's `getMessageForActivityV2` (the message with its
 * conversation), or null. A thread reply counts only when its conversation is stored too:
 * the conversation decides the surface (channel, thread or ticket thread).
 */
export const storedMessage = (
  channelId: string,
  messageId: string,
): Record<string, unknown> | null => {
  const opener = readRow('SELECT json FROM items WHERE scope=? AND messageId=? LIMIT 1', [
    `c:${channelId}`,
    messageId,
  ]);
  if (opener) {
    const md = opener['initial_message_md'];
    return {
      messageId,
      createdAt: opener['createdAt'],
      isDeleted: parseInitialMessageMd(typeof md === 'string' ? md : undefined)?.isDeleted === true,
      conversation: opener,
    };
  }
  // Thread scopes of the channel are `t:<channelId>:<threadId>`; ';' sorts right after ':'.
  const reply = readRow(
    'SELECT json FROM items WHERE messageId=? AND scope>? AND scope<? LIMIT 1',
    [messageId, `t:${channelId}:`, `t:${channelId};`],
  );
  const conversationId = reply?.['conversationId'];
  const conversation =
    typeof conversationId === 'string' ? storedConversation(channelId, conversationId) : null;
  return reply && conversation ? { ...reply, conversation } : null;
};
