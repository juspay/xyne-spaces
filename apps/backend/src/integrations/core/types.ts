/**
 * Core types for external source integration system
 * Platform-agnostic interfaces
 */

import type { DbExternalSource } from '@/database/db';
import type { EmailType, FormFieldType } from '@xyne/shared';
import type { SubjectPriority, UnreadableString } from '@xyne/spec';
import { RefetchOptions, RefetchResult } from './baseRefetch';
import type { DownloadedAttachment } from '@/services/externalAttachmentService';
export type { RefetchOptions, RefetchResult };

/**
 * Supported external source platforms
 * Add new platforms here when creating new adapters
 */
export enum ExternalSourcePlatform {
  ZOHO = 'zoho',
  SLACK = 'slack',
  SLACK_DESK = 'slack-desk',
  MICROSOFT = 'microsoft',
  GOOGLE = 'google',
  APP_DESK = 'app-desk',
  APP_CHANNELS_DESK = 'app-channels-desk', // Channels desk link to an installed app; not a message source
  APP_CHANNELS_DESK_CHANNEL = 'app-channels-desk-channel', // A channel added to a Channels desk; not a message source
  OZONETEL = 'ozonetel',
  GOOGLE_PLAY = 'google-play-reviews',
  APP_STORE = 'app-store-reviews',
  INSTAGRAM = 'instagram',
  FACEBOOK = 'facebook',
  X = 'x',
}

export interface IngestionOptions {
  /** Bypass the source's persisted cursor for an explicit full/manual fetch. */
  ignoreSyncCursor?: boolean;
  /** User-chosen backfill window. The only thing allowed to reach past the normal floor. */
  backfill?: { startDate: Date; endDate: Date };
}

/**
 * Generic parser interface
 * All platform adapters must implement this
 */
export interface Parser<TRaw, TNormalized> {
  /**
   * Parse raw payload into normalized format
   */
  parse(rawPayload: TRaw): Promise<ParseResult<TNormalized>>;

  /**
   * Validate payload structure before parsing
   */
  validate(rawPayload: TRaw): boolean;
}

/**
 * Normalized data (platform-agnostic)
 * All parsers must output this format
 */
export interface NormalizedData {
  externalId: string; // Unique message ID from external system
  externalThreadId: string; // Thread/ticket ID
  externalParentId?: string; // Parent message ID (for replies)
  rfcMessageId?: string; // RFC Message-ID header, stable across mailboxes
  referencedMessageIds?: string[]; // RFC Message-IDs from In-Reply-To + References headers
  /** Workspace user that should own newly created conversations and tickets. */
  creatorUserId?: string;

  author: {
    /** Sealed for desk Gmail (the From display name). */
    name: string | UnreadableString;
    email?: string;
    externalId?: string;
  };

  /** Message body (HTML format - subject and description combined in div); sealed for desk Gmail. */
  content: string | UnreadableString;

  attachments?: Array<{
    fileName: string;
    fileUrl: string;
    mimeType?: string;
    size?: number;
    /** MIME Content-ID (no angle brackets) for inline images from the body. */
    contentId?: string;
    /** Extra metadata to forward onto the stored MessageAttachment row. */
    metadata?: Record<string, unknown>;
  }>;

  /**
   * Attachments already uploaded to GCS by the flow/preprocessor (Gmail,
   * Microsoft Graph). When set, core ingestion uses these directly.
   */
  preDownloadedAttachments?: DownloadedAttachment[];

  // Email-specific fields (optional - for email-based integrations like Zoho)
  emailData?: {
    /** Sealed for desk Gmail. */
    subject?: string | UnreadableString;
    /** Desk Gmail: the subject without reply / forward prefixes, sealed, for a new ticket's title. */
    ticketTitle?: UnreadableString;
    /** Desk Gmail: the subject's priority keywords, as a fact. */
    subjectPriority?: SubjectPriority;
    to?: string[];
    from?: string;
    cc?: string[];
    bcc?: string[];
    replyTo?: string[];
    type?: EmailType;
    sentByUserId?: string;
    skipBlockingCheck?: boolean;
    rating?: number;
    clientVersionName?: string;
    clientVersionCode?: string;
    updateExisting?: boolean;
    syncTicketOnUpdate?: boolean;
  };

  ticketCustomFields?: Array<{
    fieldName: string;
    fieldType: FormFieldType;
    value: string;
  }>;

  metadata: {
    eventType: string; // "ticket.created", "comment.added", etc.
    timestamp: Date;
    ticketNumber?: string;
    webUrl?: string;
    
    // Zoho-specific fields
    ticketId?: string;
    threadId?: string; // Individual email/thread ID (payload.id)
    channel?: string; // "Email", "Phone", "Web", etc.
    status?: string;
    priority?: string;
    departmentId?: string;
    contactId?: string;
    contactEmail?: string;
    fromEmailAddress?: string;
    hasAttachments?: boolean;
    attachmentCount?: number;
    isReply?: boolean; // true for Ticket_Thread_Add events
    targetConversationId?: string; // append here instead of thread matching
    /** Desk Gmail: Google Meet links in the body, as a fact (the body is sealed). */
    meetLinks?: string[];
    
    [key: string]: string | number | boolean | Date | string[] | undefined; // Platform-specific metadata
  };
}

/**
 * Authentication result
 * Returned by adapter.authenticate()
 */
export interface AuthResult {
  authenticated: boolean;
  skipProcessing?: boolean; // Set to true for test webhooks, health checks, etc.
  reason?: string; // Optional reason for skipping (e.g., "test_webhook")
  metadata?: Record<string, any>;
}

/**
 * Postprocess context
 * Passed to adapter.postprocess() after conversation/message creation
 */
export interface PostprocessContext {
  conversationId: string;
  entityId: string;
  sourceId: string;
  normalizedData: NormalizedData;
  /** True when this message created the conversation (unset on the duplicate path). */
  isNew?: boolean;
}

/**
 * Parse result wrapper
 */
export interface ParseResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * Ingestion result
 */
export interface IngestionResult {
  success: boolean;
  conversationId: string;
  entityId: string;
  action: 'created' | 'updated' | 'duplicate' | 'skipped';
  isNew?: boolean;
}

/**
 * Test payload check result
 * Returned by adapter.isTestPayload()
 */
export interface TestPayloadResult {
  isTest: boolean;
  response?: {
    status: number;
    body: any;
  };
}

/**
 * External Source Adapter Interface
 * All platform adapters must implement this
 */
export interface ExternalSourceAdapter {
  /** Platform name (e.g., "zoho", "slack") */
  name: string;

  /** True when the adapter is ingested by a scheduled provider poll. */
  supportsPolling?: boolean;

  /** Authenticate incoming request (JWT, HMAC, etc.) and check if processing should be skipped */
  authenticate(
    rawBody: string,
    headers: Record<string, string | string[]>,
    secret: string,
    sourceName: string
  ): Promise<AuthResult>;

  /** Optional: Preprocess payload (fetch additional data via API) */
  preprocess?(rawPayload: unknown, source?: DbExternalSource, options?: IngestionOptions): Promise<unknown>;

  /**
   * Optional: resume cursor to persist after a successful ingest. Return null to leave the stored
   * cursor untouched — required when a run could not prove it covered its whole window.
   */
  resolveNextCursor?(source: DbExternalSource, syncStartedAt: Date): string | null;

  /**
   * Optional: called with the externalIds that failed to sync, before ingest throws. Lets an
   * adapter bound retries on a permanently-bad item instead of re-fetching it forever.
   */
  onIngestFailures?(source: DbExternalSource, failedExternalIds: string[]): Promise<void>;

  /** Optional: Dynamically determine source name for database lookup based on payload */
  getSourceNameFromDB?(payload: unknown): string | undefined;

  /** Optional: Check if the payload is a test payload and return response if it is */
  isTestPayload?(payload: unknown): TestPayloadResult;

  /** Optional: Handle webhook verification via query params (e.g., ?validationToken).
   *  Runs BEFORE source DB lookup — source may not exist yet during subscription setup. */
  isTestQueryParam?(query: Record<string, string | undefined>): TestPayloadResult;

  /** Transform platform-specific data to NormalizedData */
  transform(
    payload: unknown,
    source?: DbExternalSource,
  ): Promise<ParseResult<NormalizedData | NormalizedData[]>>;

  /** Optional: Postprocess after conversation/message creation (e.g., create tickets, trigger workflows) */
  postprocess?(context: PostprocessContext): Promise<void>;

  /**
   * Optional: manual refetch handler. Implemented in the adapter's refetch.ts.
   * Present ⇒ adapter supports the /refetch endpoint. Absent ⇒ 400 "not supported".
   */
  refetch?(source: DbExternalSource, options?: RefetchOptions): Promise<RefetchResult>;

  /**
   * Optional: outbound mail reply sender (e.g. Microsoft Graph, Gmail).
   * Present ⇒ this provider can send mail replies through the unified
   * email-service flow. Adapter encapsulates provider quirks (which
   * thread/message id to anchor on).
   */
  sendMailReply?(ctx: MailReplyContext): Promise<MailReplyResult>;

  /**
   * Optional: outbound new-email sender (no thread anchor).
   * Present ⇒ this provider can initiate brand-new email threads from xyne desk.
   */
  sendMailNew?(ctx: NewMailContext): Promise<MailReplyResult>;

  /** Optional: provider reply sender for non-email Desk interactions (e.g. Instagram DMs). */
  sendInteractionReply?(ctx: InteractionReplyContext): Promise<NormalizedData>;
}

import type { MailReplyContext, MailReplyResult, NewMailContext } from './baseMailReplySender';
import type { InteractionReplyContext } from './baseInteractionReplySender';
