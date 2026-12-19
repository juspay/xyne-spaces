import { EMAIL_RECEIVED_EVENT } from '../triggers/email-received.trigger';
import { MessageType, CallType } from '@xyne/shared';
import { EMAIL_SENT_EVENT } from '../triggers/email-sent.trigger';
import { TICKET_COMMENTED_EVENT } from '../triggers/ticket-commented.trigger';
import { TICKET_CREATED_EVENT } from '../triggers/ticket-created.trigger';
import {
  TICKET_UPDATED_EVENT,
  type TicketChanges,
  type TicketChange,
} from '../triggers/ticket-updated.trigger';
import { MESSAGE_RECEIVED_EVENT } from '../triggers/message-received.trigger';
import { CALL_EVENT, CALL_STARTED, CALL_ENDED } from '../triggers/call.trigger';
import { TAG_GENERATED_EVENT } from '../triggers/tag-generated.trigger';
import type { FormFieldTexts } from '../triggers/form-field-text';

export interface TicketEventScope {
  boardId: string | null;
  projectId: string | null;
  channelId: string | null;
}

export interface TicketCreatedEventPayload {
  ticketId: string;
  scope: TicketEventScope;
  formFieldChanges?: Record<string, TicketChange>;
  /** Never persisted or logged, see MessageReceivedEventPayload. */
  _transient?: { formFieldTexts: FormFieldTexts };
  performedBy?: { id: string | null };
}

export interface TicketUpdatedEventPayload {
  ticketId: string;
  scope: TicketEventScope;
  changes: TicketChanges;
  formFieldChanges?: Record<string, TicketChange>;
  /** Never persisted or logged, see MessageReceivedEventPayload. */
  _transient?: { formFieldTexts: FormFieldTexts };
  performedBy: { id: string | null };
}

export interface TicketCommentedEventPayload {
  ticketId: string;
  messageId: string;
  conversationId: string;
  authorId: string;
}

/** EMAIL_RECEIVED + EMAIL_SENT share the same wire shape. */
export interface EmailEventPayload {
  emailId: string;
  channelId?: string;
}

export interface MessageReceivedEventPayload {
  messageId: string;
  conversationId: string;
  channelId: string;
  authorId: string;
  msgType: MessageType;
  /** True when an edit produced this event rather than a new message. */
  isEdit?: boolean;
  /** True when the message is a reply, not the first message of its conversation. */
  isReply?: boolean;
  /**
   * Fields that must never be persisted or logged. The router drops `_transient`
   * before serialising the execution context — whether or not the trigger
   * projected the payload — so a registry miss degrades to "no transition
   * detection" rather than writing a message body onto the execution row.
   */
  _transient?: { previousContent?: string };
}

/** Ids only for sealed text: the call's title and AI summary are re-read by callId. */
export interface CallEventPayload {
  callEventType: typeof CALL_STARTED | typeof CALL_ENDED;
  callId: string;
  externalId: string;
  channelId: string | null;
  callType: CallType;
  startedAt: Date;
  endedAt: Date | null;
  durationSeconds: number | null;
  transcript: string | null;
  conversationId: string | null;
}

export interface TagGeneratedEventPayload {
  sourceId: string;
  sourceType: string;
  channelId: string;
  tags: Array<{ category: string; tag: string; reason: string | null }>;
}

export type AutomationEvent =
  | { type: typeof EMAIL_RECEIVED_EVENT; payload: EmailEventPayload }
  | { type: typeof EMAIL_SENT_EVENT; payload: EmailEventPayload }
  | { type: typeof TICKET_COMMENTED_EVENT; payload: TicketCommentedEventPayload }
  | { type: typeof TICKET_CREATED_EVENT; payload: TicketCreatedEventPayload }
  | { type: typeof TICKET_UPDATED_EVENT; payload: TicketUpdatedEventPayload }
  | { type: typeof MESSAGE_RECEIVED_EVENT; payload: MessageReceivedEventPayload }
  | { type: typeof CALL_EVENT; payload: CallEventPayload }
  | { type: typeof TAG_GENERATED_EVENT; payload: TagGeneratedEventPayload };

export type AutomationEventType = AutomationEvent['type'];
