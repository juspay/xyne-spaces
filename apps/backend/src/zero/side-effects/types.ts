import type { TableName } from '../acl/core/types';
import type { DerivedFacts, UnreadableString } from '@xyne/spec';
import type { StoredFormValue } from '@/database/repositories/formEntityValueRepository';
export type SideEffectOperation = 'insert' | 'update' | 'delete' | 'upsert';

export interface ConversationPreviousValue {
  channelId: string;
}

export interface TicketPreviousValue {
  assignedTo: string | null;
  stageName: string | null;
  statusV2: string | null;
  priority: string | null;
  title: string | null;
  description: string | null;
  eta: number | null;
  boardId: string | null;
  userGroupId: string | null;
  createdBy: string;
  channelId: string | null;
  metadata: unknown;
}

export interface TicketStageEtaPreviousValue {
  stageEta: number;
  ticketId: string;
  stageId: string;
  updatedBy: string | null;
}

export interface ReactionPreviousValue {
  messageId: string;
  emojiName: string;
  userId: string;
}

export interface MessagePreviousValue {
  messageId: string;
  conversationId: string;
  senderId: string;
  msgType: string;
  /**
   * The content, sealed, when the update is handled in the same process (REST paths read the row
   * through `db`). A queued job (the Zero collector) carries `contentFacts` instead: its payload is
   * serialized, and must not hold the text.
   */
  content?: UnreadableString;
  /** The facts the handlers decide on, worked out from the content when the job was collected. */
  contentFacts?: { slashArtifactCommand: string | null; textDigest: string | null };
  isDeleted?: boolean;
  channelId?: string;
  isThreadReply: boolean;
  metadata?: unknown;
}

export interface TicketTagPreviousValue {
  tagName: string;
  ticketId: string;
}

export interface FormEntityValuePreviousValue {
  entityId: string;
  fieldId: string;
  entityType: string;
  value: StoredFormValue;
  textHash: string | null;
}

export interface DelayedMessagePreviousValue {
  scheduledFor: number;
  status: string;
}

export interface ChannelPreviousValue {
  name: string;
  scopeType: string | null;
}

export interface EmailReadPreviousValue {
  lastReadEmailId: string;
  ticketId?: string;
  userId?: string;
}

export interface CanvasParticipantPreviousValue {
  canvasId: string;
  userId: string | null;
  userGroupId?: string | null;
  channelId?: string | null;
  role: string;
}

export interface UserGroupMappingPreviousValue {
  userGroupId: string;
  userId: string;
}

export interface ViewAccessPreviousValue {
  viewId: string;
  entityType: string;
  entityId: string;
  sharedBy: string;
}

export interface ChannelParticipantPreviousValue {
  channelId: string;
  userId: string;
}

export interface ChannelUserStatusPreviousValue {
  lastViewedAt: number | null;
  unreadCount: number;
  channelId: string;
  userId: string;
}

export interface ConversationParticipantPreviousValue {
  lastReadAt: number | null;
  lastReplyAt: number | null;
  conversationId: string;
  userId: string;
  /** Set for a delete: why the user was in the thread (MENTIONED rows carry a PII share). */
  participationType?: string | null;
}

export interface ConversationLabelMappingPreviousValue {
  channelId: string;
  labelId: string;
  conversationId: string;
}

export type PreviousValue =
  | ConversationPreviousValue
  | TicketPreviousValue
  | TicketStageEtaPreviousValue
  | ReactionPreviousValue
  | MessagePreviousValue
  | TicketTagPreviousValue
  | FormEntityValuePreviousValue
  | DelayedMessagePreviousValue
  | ChannelPreviousValue
  | EmailReadPreviousValue
  | CanvasParticipantPreviousValue
  | UserGroupMappingPreviousValue
  | ViewAccessPreviousValue
  | ChannelParticipantPreviousValue
  | ChannelUserStatusPreviousValue
  | ConversationParticipantPreviousValue
  | ConversationLabelMappingPreviousValue
  | TicketStageRequestPreviousValue;

export interface TicketStageRequestPreviousValue {
  status: string;
  stageId: string;
  submittedBy: string;
  ticketId: string;
}

export interface SideEffectJobConfig {
  entityType: TableName;
  entityId: string;
  operation: SideEffectOperation;
  args?: any;
  previousValue?: PreviousValue;
  /**
   * Facts the encryption service extracted from the message's encrypted content (REST
   * reply route under the client manifest). When present, consumers use these instead of
   * parsing `content`, which is ciphertext.
   */
  derived?: DerivedFacts;
}

export type SideEffectJobsAccumulator = SideEffectJobConfig[];

export type SideEffectOperationConfigMap = {
  [K in TableName]?: SideEffectOperation[];
};

export const SIDE_EFFECT_OPERATION_CONFIG: SideEffectOperationConfigMap = {
  reactions: ['insert', 'delete'],
  messages: ['insert', 'delete', 'update'],
  ticket_tags: ['insert', 'update', 'delete'],
  ticket_tag_mappings: ['insert', 'update', 'delete'],
  call_participants: ["insert", "update"],
  channel_participants: ['insert', 'delete'],
  canvas_participants: ['insert', 'update', 'delete'],
  view_access: ['insert', 'delete'],
  user_group_mappings: ['insert', 'delete'],
  conversations: ['insert', 'delete'],
  calls: ['update'],
  tickets: ['update'],
  ticket_assignments: ['insert', 'update'],
  ticket_stage_eta: ['insert', 'update', 'delete', 'upsert'],
  rcas: ['insert', 'update'],
  ticket_sub_ticket_mappings: ['insert'],
  ticket_reference_mappings: ['insert', 'delete'],
  canvases: ['insert'],
  form_entity_values: ['insert', 'update', 'delete'],
  delayed_messages: ['insert', 'update', 'delete'],
  channels: ['update'],
  email_reads: ['insert', 'update', 'delete'],
  conversation_label_mappings: ['insert', 'delete'],
  channel_user_status: ['update'],
  // delete: a MENTIONED row carried a share of hidden PII values; its grant is revoked (DLP).
  conversation_participants: ['update', 'delete'],
  // DLP: reveal grants are revoked when a group is deleted, and when a user leaves the workspace,
  // is made inactive or becomes a guest (the collector queues only those user updates).
  user_groups: ['delete'],
  users: ['update'],
  ticket_stage_requests: ['insert', 'update', 'upsert'],
};

export function createSideEffectJobsAccumulator(): SideEffectJobsAccumulator {
  return [];
}
