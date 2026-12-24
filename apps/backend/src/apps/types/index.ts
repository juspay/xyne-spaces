import type { TicketCustomFormData, TicketCustomFormFieldValue } from '@/database/repositories/formsRepository';
import type { UnreadableString } from '@xyne/spec';

/**
 * Enum for chat event types
 */
export enum ChatEventType {
    MESSAGE_POSTED = 'MESSAGE_POSTED',
    MESSAGE_UPDATED = 'MESSAGE_UPDATED',
    MESSAGE_DELETED = 'MESSAGE_DELETED',
}

/**
 * Enum for file upload event types
 */
export enum FileUploadEventType {
    FILE_UPLOADED = 'FILE_UPLOADED',
}

/**
 * Enum for ticket event types
 */
export enum TicketEventType {
    TICKET_CREATED = 'TICKET_CREATED',
}

/**
 * Enum for app event types
 */
export enum AppEventType {
    APP_MENTION = 'APP_MENTIONED',
    DM = 'DIRECT_MESSAGE',
    USER_MENTIONED = 'USER_MENTIONED',
    EMAIL = 'EMAIL',
    ADDITIONAL_FORM_FIELD_UPDATED = 'ADDITIONAL_FORM_FIELD_UPDATED',
    DESK_REPLY = 'DESK_REPLY',
    CALL_SUMMARY_READY = 'CALL_SUMMARY_READY',
}

export enum ContentFormat {
    MARKDOWN = 'markdown',
}

/**
 * Attachment interface for app events
 */
export interface AppEventAttachment {
    attachmentId: string;
    /** Sealed when read from MessageAttachment.originalFilename. */
    fileName: string | UnreadableString;
    /** The file name's lowercase extension (a fact of the sealed name); null when it has none. */
    fileExtension?: string | null;
    fileSize: number;
    mimeType: string;
    fileUrl: string;
}

/** An attachment read from the database: its name is the sealed column's value. */
export type StoredAppEventAttachment = AppEventAttachment & { fileName: UnreadableString };

/**
 * Payload type for APP_MENTION events
 */
export interface AppMentionEventPayload {
    /** Additive trusted routing context for headless recipients such as Claw. */
    workspaceId?: string;
    orgId?: string;
    orgMemberId?: string;
    conversationId: string;
    messageId: string;
    /** Sealed when read from Message.content: it leaves only through the app-webhook egress. */
    content: string | UnreadableString;
    cleanContent: string;
    createdAt: Date | number;
    userId: string;
    senderName?: string;
    channelId: string;
    channelName?: string;
    attachments?: AppEventAttachment[];
    metadata?: Record<string, unknown>;
    /**
     * Only to a Claw agent (a recipient whose user is an AGENT): the token it calls
     * /internal/claw/user/... with, as the user who mentioned it (services/clawUserToken.ts).
     */
    clawUserToken?: string;
}

/**
 * Payload type for DM events
 */
export interface DMEventPayload {
    workspaceId?: string;
    orgId?: string;
    orgMemberId?: string;
    conversationId: string;
    messageId: string;
    /** Sealed when read from Message.content: it leaves only through the app-webhook egress. */
    content: string | UnreadableString;
    cleanContent: string;
    createdAt: Date | number;
    userId: string;
    senderName?: string;
    channelId: string;
    channelName?: string;
    attachments?: AppEventAttachment[];
    metadata?: Record<string, unknown>;
    /** As AppMentionEventPayload.clawUserToken, for the user who sent the message. */
    clawUserToken?: string;
}

/**
 * Payload type for USER_MENTIONED events — fired when any user is mentioned
 * in a channel where an app is a participant.
 */
export interface UserMentionedEventPayload {
    workspaceId?: string;
    orgId?: string;
    orgMemberId?: string;
    conversationId: string;
    messageId: string;
    /** Sealed when read from Message.content: it leaves only through the app-webhook egress. */
    content: string | UnreadableString;
    cleanContent: string;
    createdAt: Date | number;
    userId: string;
    senderName?: string;
    channelId: string;
    channelName?: string;
    mentionedUserIds: string[];
    metadata?: Record<string, unknown>;
}

/**
 * Payload type for EMAIL events
 */
export interface EmailEventPayload {
    workspaceId?: string;
    orgId?: string;
    conversationId: string;
    /** emails.subject / emails.body (sealed): opened only as the event goes out (externalBody). */
    subject: UnreadableString;
    content: UnreadableString;
    to : string[];
    from : string;
    recipients: string[];
    parentId: string;
    id : string;
    ticketId: string;
    channelName: string;
}

/**
 * Payload type for ADDITIONAL_FORM_FIELD_UPDATED events
 * Fired when any additional form field on a ticket is updated.
 * Apps can filter by fieldName to handle specific fields (e.g., "Merchant ID").
 */
export interface AdditionalFormFieldUpdatedPayload {
    ticketId: string;
    conversationId: string;
    channelId: string;
    boardId: string;
    boardName: string;
    fieldName: string;
    /** Sealed when a text field's value was read sealed: it leaves only through the app-webhook egress. */
    fieldValue: string | UnreadableString;
    previousValue?: string | UnreadableString;
    updatedBy: string;
    workspaceId: string;
    orgId?: string;
}

export interface DeskReplyAttachment {
    name: string;
    url: string;
    mimeType: string;
    size?: number;
}

export interface DeskReplyEventPayload {
    channelId: string;
    conversationId: string;
    ticketId?: string;
    threadId: string;
    externalId: string;
    /** Plain, or an UnreadableString (an automation reply using an email's text): opened as the event goes out. */
    body: string | UnreadableString;
    attachments?: DeskReplyAttachment[];
    replierUserId: string;
    replierName?: string;
    workspaceId?: string;
}

/**
 * One participant of a call, as delivered to apps. `userId` is null for
 * external (non-Xyne) invitees — the DB stores a synthetic id on those rows to
 * satisfy a NOT NULL constraint, and it resolves to no real user.
 */
export interface CallSummaryParticipant {
    userId: string | null;
    name: string;
    email: string | null;
    isExternal: boolean;
    joinedAt: string | null;
    leftAt: string | null;
}

/**
 * Payload for CALL_SUMMARY_READY — delivered to the app that scheduled the
 * call once its detailed summary finishes generating (first run or a
 * regeneration). `summary` is the summary canvas rendered to markdown, so the
 * app needs no follow-up call to read it; the transcript stays behind
 * `transcriptUrl` because a full transcript is too large to deliver inline.
 */
export interface CallSummaryReadyEventPayload {
    callId: string; // Call.externalId — the id every /api/apps/calls route takes
    installedAppId: string;
    userId: string; // the user the app is installed for (the call's creator)
    workspaceId: string | null;
    /** Call.title is sealed. */
    title: UnreadableString | null;
    startedAt: string | null;
    endedAt: string | null;
    durationSeconds: number | null;
    summary: string;
    summaryTemplateId: string | null;
    detailedSummaryCanvasId: string;
    transcriptUrl: string;
    participants: CallSummaryParticipant[];
}

/**
 * Base app event type with dynamic, event-specific payload
 */
export interface BaseAppEvent {
    eventType: AppEventType;
    payload: AppMentionEventPayload | DMEventPayload | UserMentionedEventPayload | EmailEventPayload | AdditionalFormFieldUpdatedPayload | DeskReplyEventPayload | CallSummaryReadyEventPayload;
    timestamp: string; // ISO timestamp
}

/**
 * Response type for chat action API endpoints (postMessage, updateMessage)
 */
export interface ChatActionResponse {
    eventType: ChatEventType;
    conversationId: string;
    messageId: string;
    channelId?: string;
    ticketId?: string;
}

/**
 * Response type for file upload API endpoints (uploadFiles)
 */
interface FileAttachment {
    fileid: string;
    originalFilename: string;
    url: string;
    size: number;
    mimeType: string;
}
export interface FileUploadResponse {
    eventType: FileUploadEventType;
    conversationId: string;
    messageId: string;
    attachments: Array<FileAttachment>;
}

/**
 * Response type for ticket action API endpoints (createTicket)
 */
export interface TicketActionResponse {
    eventType: TicketEventType;
    ticketId: string;
    xyneId: string;
    conversationId: string;
    messageId: string;
}

export interface PaginatedResponse<T> {
    items: T[];
    nextCursor?: string; 
    hasMore: boolean;
}


export interface PaginationRequest {
    limit?: number; 
    cursor?: string; 
}

/**
 * Channel history item - represents a message in a channel
 */
export interface ChannelHistoryItem {
    initialMessageId: string;
    conversationId: string;
    content: UnreadableString;
    /** The content, or "Sent an attachment" when it is blank: sealed either way (Slack's `text`). */
    cleanContent: UnreadableString;
    userId: string;
    createdAt: Date;
    ticketId?: string;
    attachments?: StoredAppEventAttachment[];
}

/**
 * Cursor for channel history pagination
 */
export interface ChannelHistoryCursor {
    conversationId: string;
    createdAt: number; // timestamp
}

/**
 * Request type for channel history API endpoint
 */
export interface ChannelHistoryRequest extends PaginationRequest {
    channelId: string;
}

/**
 * Response type for channel history API endpoint
 */
export interface ChannelHistoryResponse extends PaginatedResponse<ChannelHistoryItem> {
    channelId: string;
}

/**
 * Conversation reply item - represents a message in a conversation
 */
export interface ConversationRepliesItem {
    messageId: string;
    conversationId: string;
    parentMessageId: string;
    content: UnreadableString;
    /** The content, or "Sent an attachment" when it is blank: sealed either way (Slack's `text`). */
    cleanContent: UnreadableString;
    userId: string;
    createdAt: Date;
    ticketId?: string;
    attachments?: StoredAppEventAttachment[];
}

/**
 * Cursor for conversation replies pagination
 */
export interface ConversationRepliesCursor {
    messageId: string;
    createdAt: number;
}

export interface ChannelsResponse {
    id: string;
    name: string;
    description?: string;
    type: string;
    scopeType: string;
    visibility: string;
    // Nullable: a channel may have no project (channel.projectId is being decoupled).
    // Passthrough — present → same value, else null.
    projectId: string | null;
    createdBy: string;
    createdAt: Date;
    participantCount: number;
}

/**
 * Channel list item - represents a channel in the list API
 */
export interface ChannelListItem {
    id: string;
    name: string;
    description?: string;
    scopeType: string;
    visibility?: string;
    // Nullable: a channel may have no project (channel.projectId is being decoupled).
    // Passthrough — present → same value, else null.
    projectId: string | null;
    createdBy: string;
    createdAt: Date;
}

/**
 * Response type for channel list API endpoint
 */
export interface ChannelListResponse extends PaginatedResponse<ChannelListItem> {}

/**
 * Request type for conversation replies API endpoint
 */
export interface ConversationRepliesRequest extends PaginationRequest {
    channelId: string;
    conversationId: string;
}

/**
 * Response type for conversation replies API endpoint
 */
export interface ConversationRepliesResponse extends PaginatedResponse<ConversationRepliesItem> {
    channelId: string;
}

/**
 * Email reply item — one email in a thread
 */
export interface EmailRepliesItem {
    id: string;
    parentId: string;
    type: string;
    /** Sealed (Email.subject / Email.body). */
    subject: UnreadableString;
    content: UnreadableString;
    to: string[];
    from: string;
    cc: string[];
    bcc: string[];
    createdAt: Date;
}

/**
 * Cursor for email replies pagination
 */
export interface EmailRepliesCursor {
    id: string;
    createdAt: number;
}

/**
 * Request type for email replies API endpoint
 */
export interface EmailRepliesRequest extends PaginationRequest {
    channelId?: string;
    channelName?: string;
    conversationId: string;
}

/**
 * Response type for email replies API endpoint
 */
export interface EmailRepliesResponse extends PaginatedResponse<EmailRepliesItem> {}

/** Ticket row returned by list-by-merchant-sender apps API */
/** Custom form data as apps get it: every field's value is text, whatever its type. */
export type AppCustomFormData = Omit<TicketCustomFormData, 'fields'> & {
  fields: (Omit<TicketCustomFormFieldValue, 'value'> & { value: UnreadableString | null })[];
};

export type MerchantTicketListItem = {
  ticketId: string;
  xyneId: string;
  title: UnreadableString;
  statusV2: string;
  stageName: string;
  priority: string;
  createdAt: Date;
  lastEmailAt: Date;
  conversationId: string;
  channelId: string;
  boardId?: string | null;
  projectId?: string;
  merchantId?: string | null;
  senderEmail?: string;
  senderName?: string;
  customFormData?: AppCustomFormData | null;
  assignedTo?: string | null;
  assignedToUser?: TicketUserInfo | null;
  createdBy?: string;
  createdByUser?: TicketUserInfo | null;
};

/**
 * Identity details of a user attached to a ticket (assignee / creator / updater).
 */
export interface TicketUserInfo {
  userId: string;
  email: string;
  name: string;
  displayName: string | null;
}

export interface MerchantTicketsListResponse extends PaginatedResponse<MerchantTicketListItem> {}

/**
 * User data response for user API endpoint
 */
export interface UserResponse {
    userId: string;
    name: string;
    email: string;
    picture: string | null;
    userType: string;
    status: string;
    joined: Date;
    statusEmoji: string | null;
    statusContent: UnreadableString | null;
    statusExpiryAt: Date | null;
    activityStatus: string | null;
}

/**
 * User group data response for user groups API endpoint
 */
export interface UserGroupResponse {
    id: string;
    name: string;
    alias: string | null;
    description: string | null;
    isActive: boolean;
    memberCount: number;
    createdAt: Date;
    updatedAt: Date;
}
