import type { MessageType } from '@xyne/shared';
import {
  serializeInitialMessageMd,
  serializeParentMessageMd,
} from '@xyne/shared/activity-metadata';
import { isCiphertextValue } from '@xyne/shared/crypto/field-decrypt';

const USER_MESSAGE = 'USER' as MessageType.USER;

/** As the dashboard's `utils/undecryptableMessage.ts`. */
export const UNDECRYPTABLE_MESSAGE_TEXT = "Couldn't display this message";

/** Message text that reached the UI still encrypted: this device could not decrypt it. */
export const isUndecryptableMessage = (content: unknown): boolean => isCiphertextValue(content);

/** Message HTML for a plain-text preview: the placeholder when it is still encrypted. */
export const previewableMessage = (content: string | null | undefined): string =>
  isUndecryptableMessage(content) ? UNDECRYPTABLE_MESSAGE_TEXT : (content ?? '');

type ConversationRow = {
  conversationId?: string | null | undefined;
  initialMessageId?: string | null | undefined;
  parentMessageId?: string | null | undefined;
  createdBy?: string | null | undefined;
  createdAt?: number | null | undefined;
  initial_message_md?: string | null | undefined;
  parent_message_md?: string | null | undefined;
};

const placeholderInitialMessage = (row: ConversationRow): string | null => {
  const { conversationId, initialMessageId, createdBy, createdAt, initial_message_md: md } = row;
  if (!isCiphertextValue(md)) return null;
  if (!conversationId || !initialMessageId || !createdBy || !createdAt) return null;
  return serializeInitialMessageMd({
    messageId: initialMessageId,
    conversationId,
    senderId: createdBy,
    content: md,
    msgType: USER_MESSAGE,
    hasAttachment: false,
    edited: false,
    isDeleted: false,
    showInChannel: false,
    createdAt,
    isSent: true,
  });
};

const placeholderParentMessage = (row: ConversationRow): string | null => {
  const { parentMessageId, parent_message_md: md } = row;
  if (!isCiphertextValue(md) || !parentMessageId) return null;
  return serializeParentMessageMd({
    messageId: parentMessageId,
    senderId: '',
    content: md,
    msgType: USER_MESSAGE,
    createdAt: 0,
  });
};

// By row, so an unchanged row keeps its identity and its list cell does not render again.
const placeholderRows = new WeakMap<object, object>();

/**
 * A conversation whose first message, or the message it replies to, is still wholly encrypted,
 * with that message rebuilt from the row's own columns so the chat has something to draw. Its
 * content stays ciphertext, which `htmlToMD` turns into the placeholder. Any other conversation
 * is returned as is.
 */
export function withUndecryptableMessage<T extends ConversationRow>(conversation: T): T {
  const known = placeholderRows.get(conversation);
  if (known) return known as T;

  const initialMd = placeholderInitialMessage(conversation);
  const parentMd = placeholderParentMessage(conversation);
  if (!initialMd && !parentMd) return conversation;

  const row = {
    ...conversation,
    ...(initialMd ? { ['initial_message_md']: initialMd } : {}),
    ...(parentMd ? { ['parent_message_md']: parentMd } : {}),
  };
  placeholderRows.set(conversation, row);
  return row;
}
