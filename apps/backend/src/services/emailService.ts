import { emitDomainEvent } from '@/events/emitDomainEvent';
import { ingestEmailThreadTx } from '@/bypassAcl/transactions/emailService';
/**
 * Email Service
 * Handles email-related operations including creating conversations with emails
 * Similar to ConversationService but specifically for email handling
 */

import {
  ConversationRepository,
  CreateConversationInput,
} from '@/database/repositories/conversationRepository';
import { MessageRepository, CreateMessageInput } from '@/database/repositories/messageRepository';
import { EmailRepository } from '@/database/repositories/emailRepository';
import { syncTicketEmailCount } from '@/database/syncTicketEmailCount';
import { advanceLastEmailAt } from '@/database/ticketLastEmailAt';
import {
  MessageAttachmentRepository,
  CreateMessageAttachmentInput,
} from '@/database/repositories/messageAttachmentRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { UserRepository } from '@/database/repositories/users';
import { BoardRepository } from '@/database/repositories/boardRepository';
import { EmailChannelPreferenceRepository } from '@/database/repositories/emailChannelPreferenceRepository';
import { DatabaseClient } from '@/database/client';
import { Prisma } from '@prisma/client';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import type { OutgoingAttachment } from '@/integrations/core/baseMailReplySender';
import { plainMailText, type MailText } from '@/services/email/unreadableMail';
import { withCustomerReplyDlp } from '@/services/dlp/customerReply';
import { ChannelExternalSourceResolver } from '@/services/channelExternalSourceResolver';
import { openForSocket, websocketService } from './websocketService';
import { readRowFacts } from '@/database/readFacts';
import { createHash, randomUUID } from 'node:crypto';
import { redisService } from './redisService';
import { registerAutoDraftRun } from './autoDraftRunStore';
import {
  clearConversationAgentProgress,
  listConversationAgentProgress,
  requestClawAgentCancel,
} from './agentProgressService';
import { resolveDefaultReplyRecipients } from '@/utils/email';
import { isRegisteredBot, getBotInfo } from '@/bots/core/bot-utils';
import { syncUserWorkload } from '@/utils/workloadUtils';
import { ticketAssignmentService, primaryUserIdOf } from '@/services/ticketAssignmentService';
import { queueTicketForAutoAssign } from '@/services/assignmentDrainService';
import {
  type BoardMetadata,
  isDeskChannelType,
  EmailType,
  ChannelType,
  AttachmentEntityType,
  VespaOperationType,
  VespaInsertionStatus,
  MessageDirection,
  ExternalEntityType,
  TicketPriority,
  ActivityType,
  NotificationType,
  AutoDraftStatus,
  AutoDraftMode,
} from '@xyne/shared';
import { derive, joinTextTemplate, UnreadableString, type SubjectPriority } from '@xyne/spec';
import { composeSafe, matchKeywordsSafe } from '@/services/encryption/unreadableBuilder';
import { unreadableTextValue, shapedText } from '@/services/llm/unreadablePrompt';
import { UploadedFileResult } from './fileUploadService';
import { config } from '@/config/env';
import { vespaQueue } from '@/queues/vespaQueue';
import { ticketSchema, mailSchema } from '@/vespa/src/types';
import { logger } from '@/utils/logger';
import { resolveChannelDefaultBoard } from '@/utils/channelDefaultBoard';
import { messageMetadataService } from '@/services/messageMetadataService';
import { db } from '@/database/client';
import { currentWorkspaceId } from '@/database/tenant/context';
import {
  clearAutoDraftSeedGenerating,
  discardOpeningAutoDraftSeed,
  incrementUnreadForCaughtUpUsers,
  markAutoDraftSeedGenerating,
} from '@/bypassAcl/workspace/emailServices';
import { NAMESPACE } from '@/vespa/vespaConfig';
import { processMeetLinksFromEmail } from './meetLinkService';
import { repositories } from '@/database/repositories';
import { notificationService } from '@/services/notificationService';
import { syncConversationTicketMdFromPrismaTicket } from '@/utils/ticketMd';
import { generateDescriptionUnreadable } from './agents/description-generator';
import { dispatchEmailEventForEmailId } from '@/apps/core/emailUtils';
import { normalizeRfcMessageId } from '@/utils/emailRfcMessageId';
import { TICKET_CREATED_EVENT } from '@/automations/triggers/ticket-created.trigger';
import { emitTicketUpdated } from '@/automations/triggers/ticket-updated.trigger';
import { v4 as uuidv4 } from 'uuid';
import { marked } from 'marked';
import { emailClassificationQueue } from '@/queues/emailClassificationQueue';
import { ticketDuplicateService, type DuplicateScopeFieldValue } from '@/services/ticketDuplicateService';
import { tagGenerationPipeline } from '@/tags/pipeline';
import { DESK_EMAIL_SOURCE_TYPE, deskEmailConfigKey } from '@/tags';
import { buildDraftEmailClawTask, buildOpeningDraftEmailClawTask } from '@/agents/xyne-ai/prompts/draft';
import { clawClient } from '@/automations/services/claw-client';
import { convert as htmlToText } from 'html-to-text';
import type { UserInfo as AgentUserInfo } from '@/agents/xyne-ai/tools/types';
import { computeSlaDueDates } from '@/utils/slaCalculator';
import {
  hasExternalInteractionEmailChanged,
} from '@/services/externalInteractionUpdate';
import type { TicketLike } from '@/automations/triggers/ticket-context';
import type { Db, DbTx } from '@/database/db';
import { updateExternalInteractionTx } from '@/bypassAcl/transactions/emailService';
import { createConversationWithEmailTx } from '@/bypassAcl/transactions/emailService';
import { addEmailToConversationTx } from '@/bypassAcl/transactions/emailService';
import { createConversationFromEmailTx } from '@/bypassAcl/transactions/emailService';
import { plainTextDigest, textDigestsOf } from '@/utils/textDigest';

export function stripCitationBlock(text: string): string {
  if (!text) return text;
  return text.replace(/\s*<citation\b[^>]*>([\s\S]*?)<\/citation>\s*/gi, '');
}

export const CLF_TOKEN_RE = /([【[⟦])(clf-[A-Za-z0-9_.:-]+#\d+)([】\]⟧])/g;


interface UserInfo {
  id: string;
  name: string;
  email: string;
  picture?: string;
}

/**
 * App-desk source binding for an ingested message. When set, the ExternalMessage
 * link row binding (externalSourceId, externalId) → Email is written inside the
 * same DB transaction as the Email write, so a crash cannot leave an Email
 * without the link that per-source thread continuation and reply routing rely on.
 */
export interface ExternalSourceLink {
  externalSourceId: string;
  externalId: string;
  externalThreadId: string;
}

export interface CreateConversationWithEmailParams {
  channelId: string;
  boardId?: string; // @deprecated - Target board for ticket creation. Now fetched from EmailChannelPreference table. Kept for backward compatibility.
  userId: string;
  /** Sealed for desk Gmail (the provider's subject and body are never text here). */
  emailSubject: string | UnreadableString;
  emailBody: string | UnreadableString;
  /**
   * Desk Gmail: the new ticket's title (the subject without reply / forward prefixes, sealed) and the
   * subject's priority keywords, from compose and facts of the sealed message.
   */
  ticketTitle?: UnreadableString;
  subjectPriority?: SubjectPriority;
  /** Desk Gmail: Google Meet links of the (sealed) body, as a fact. */
  meetLinks?: string[];
  emailTo: string[];
  emailFrom: string;
  emailCc?: string[];
  emailBcc?: string[];
  emailReplyTo?: string[];
  externalThreadId: string;
  externalMessageId: string;
  externalSourceId?: string;
  rfcMessageId?: string | null;
  ticketMetadata?: Record<string, unknown>;
  uploadedFiles?: UploadedFileResult[];
  receivedAt?: Date;
  // Type of the initial email row. Defaults to DEFAULT (inbound thread root).
  // Outbound-new flows (compose / apps email-ticket creation) pass COMPOSE.
  emailType?: EmailType;
  // User who sent this email, for outbound-new flows. Null/undefined for inbound.
  sentByUserId?: string;
  rating?: number;
  clientVersionName?: string;
  clientVersionCode?: string;
  // Scope-field values for per-channel duplicate detection: the caller's raw
  // custom-field write payload entries (fieldId + raw value), normalized and
  // expanded inside ticketDuplicateService. Undefined (or a missing configured value)
  // → the duplicate check is skipped, never widened to project-wide.
  scopeFieldValues?: DuplicateScopeFieldValue[];
  deferChannelSideEffects?: boolean;
  // The caller assigns the ticket itself, so the classification job must not
  // move its group or assignee.
  skipAutoAssignment?: boolean;
  // Called once the conversation/email/ticket/thread-link transaction commits,
  // before the slower post-create side effects run.
  onThreadCommitted?: () => Promise<void>;
}

export interface AddEmailToConversationParams {
  conversationId: string;
  /** Sealed for desk Gmail. */
  emailSubject: string | UnreadableString;
  emailBody: string | UnreadableString;
  /** Desk Gmail: Google Meet links of the (sealed) body, as a fact. */
  meetLinks?: string[];
  emailTo: string[];
  emailFrom: string;
  emailCc?: string[];
  emailBcc?: string[];
  emailReplyTo?: string[];
  externalThreadId: string;
  externalMessageId: string;
  externalSourceId?: string;
  rfcMessageId?: string | null;
  emailType?: EmailType;
  sentByUserId?: string;
  rating?: number;
  clientVersionName?: string;
  clientVersionCode?: string;
  uploadedFiles?: UploadedFileResult[];
  receivedAt?: Date;
  /** See CreateConversationWithEmailParams.deferChannelSideEffects. */
  deferChannelSideEffects?: boolean;
}

export interface UpdateExternalInteractionParams {
  emailId: string;
  /** The provider's new subject; absent when the update carries none (the stored one, sealed, stays). */
  subject?: string;
  body: string;
  from: string;
  externalThreadId: string;
  externalMessageId: string;
  type: EmailType;
  sentByUserId?: string | null;
  rating?: number | null;
  clientVersionName?: string | null;
  clientVersionCode?: string | null;
  syncTicket?: boolean;
  updatedBy?: string | null;
}

export interface CreateConversationFromEmailParams {
  channelId: string;
  userId: string;
  /** The new ticket's title (demerge: the source ticket's stored title, sealed). */
  ticketTitle: UnreadableString;
  /** The demerged email's stored subject and body (sealed). */
  emailSubject: UnreadableString;
  emailBody: UnreadableString;
  emailTo: string[];
  emailFrom: string;
  emailCc?: string[];
  emailBcc?: string[];
  externalThreadId: string;
  externalMessageId: string;
  rfcMessageId?: string | null;
  projectId: string;
  boardId: string;
  stageName: string;
  userGroupId?: string;
  ticketMetadata?: Record<string, unknown>;
}

export interface IngestEmailThreadParams {
  channelId: string;
  externalThreadId: string;
  externalSourceId: string;
  userId: string;
  emails: Array<{
    externalMessageId: string;
    rfcMessageId?: string | null;
    /** Sealed for desk Gmail. */
    subject: string | UnreadableString;
    body: string | UnreadableString;
    /** Desk Gmail: the subject's priority keywords and the body's Meet links, as facts (both are sealed). */
    subjectPriority?: SubjectPriority;
    meetLinks?: string[];
    from: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    replyTo?: string[];
    receivedAt: Date;
    type?: EmailType;
    uploadedFiles?: UploadedFileResult[];
  }>;
  ticketMetadata?: Record<string, unknown>;
  referencedMessageIds?: string[];
}

export interface IngestEmailThreadResult {
  conversationId: string;
  ticketId?: string;
  ticketXyneId?: string;
  inserted: number;
  duplicates: number;
  isNew: boolean;
  blocked?: boolean;
  wasVespaMerge?: boolean;
}

interface ThreadTxResult {
  conversationId: string;
  ticketId?: string;
  ticketXyneId?: string;
  inserted: number;
  duplicates: number;
  isNew: boolean;
  wasVespaMerge?: boolean;
  insertedEmailIds: string[];
}

export const SUBJECT_PREFIX_REGEX = /^\s*(?:(?:re|fwd|fw)\s*:\s*)+/i;

export function derivePriorityFromSubject(subject: string): TicketPriority {
  const normalizedSubject = (subject || '').replace(SUBJECT_PREFIX_REGEX, '').toLowerCase();

  if (/\b(critical|sev0|p0)\b/.test(normalizedSubject)) {
    return TicketPriority.CRITICAL;
  }

  if (/\b(urgent|high|sev1|p1)\b/.test(normalizedSubject)) {
    return TicketPriority.HIGH;
  }

  if (/\b(medium|normal|sev2|p2)\b/.test(normalizedSubject)) {
    return TicketPriority.MEDIUM;
  }

  return TicketPriority.LOW;
}

/** derivePriorityFromSubject's keywords, highest priority first. */
const PRIORITY_KEYWORDS = new Map<string, string[]>([
  [TicketPriority.CRITICAL, ['critical', 'sev0', 'p0']],
  [TicketPriority.HIGH, ['urgent', 'high', 'sev1', 'p1']],
  [TicketPriority.MEDIUM, ['medium', 'normal', 'sev2', 'p2']],
]);

/** derivePriorityFromSubject for a sealed subject: its keywords matched without reading it. */
export async function derivePriorityFromSealedSubject(subject: UnreadableString, workspaceId: string): Promise<TicketPriority> {
  const matches = await matchKeywordsSafe(subject, PRIORITY_KEYWORDS, { workspaceId });
  return ([...PRIORITY_KEYWORDS.keys()].find((priority) => matches.has(priority)) as TicketPriority | undefined) ?? TicketPriority.LOW;
}

/**
 * A new email ticket's title and priority. A plain subject (Outlook, Zoho, compose) is read here; a sealed
 * one (desk Gmail) comes with them, from compose and facts of the sealed message, and is never read.
 */
export function newEmailTicketFields(
  subject: string | UnreadableString,
  sealed: { ticketTitle?: UnreadableString; subjectPriority?: SubjectPriority },
): { title: string | UnreadableString; priority: TicketPriority } {
  if (typeof subject === 'string') {
    const title = (subject ?? '').replace(SUBJECT_PREFIX_REGEX, '').trim() || subject;
    return { title, priority: derivePriorityFromSubject(subject) };
  }
  if (!sealed.ticketTitle) throw new Error('A sealed email subject comes with its ticket title');
  return { title: sealed.ticketTitle, priority: TicketPriority[sealed.subjectPriority ?? 'LOW'] };
}

/** The text a Meet link scan reads: a plain body, or a sealed body's Meet links (fact `meetLinks`). */
function meetLinkText(body: string | UnreadableString, meetLinks: string[] | undefined): string {
  return typeof body === 'string' ? body : (meetLinks ?? []).join(' ');
}

export class EmailService {
  private conversationRepository: ConversationRepository;
  private messageRepository: MessageRepository;
  emailRepository: EmailRepository;
  private messageAttachmentRepository: MessageAttachmentRepository;
  private channelRepository: ChannelRepository;
  private userRepository: UserRepository;
  private boardRepository: BoardRepository;
  private emailChannelPreferenceRepository: EmailChannelPreferenceRepository;
  prisma: Db;

  constructor() {
    this.conversationRepository = new ConversationRepository();
    this.messageRepository = new MessageRepository();
    this.emailRepository = new EmailRepository();
    this.messageAttachmentRepository = new MessageAttachmentRepository();
    this.channelRepository = new ChannelRepository();
    this.userRepository = new UserRepository();
    this.boardRepository = new BoardRepository();
    this.emailChannelPreferenceRepository = new EmailChannelPreferenceRepository();
    this.prisma = DatabaseClient.getInstance();
  }

  /**
   * Looks up the active SLA policy for (boardId, priority) and returns the
   * computed resolution deadline to store in `eta`, but only when the board
   * has `slaPolicyType === 'priority'` in its metadata.
   *
   * The response deadline is intentionally NOT stored — it is derived at
   * runtime from the policy config.  Returns null when:
   *   - boardId is null/undefined
   *   - the board's slaPolicyType is not 'priority'
   *   - no active policy exists for this board+priority combination
   *   - any lookup/computation error occurs
   */
  private async getSlaResolutionDue(
    boardId: string | null | undefined,
    priority: TicketPriority,
    receivedAt: Date,
  ): Promise<Date | null> {
    if (!boardId) return null;
    try {
      // Only apply priority-based SLA when the board has explicitly opted in.
      const board = await this.prisma.board.findUnique({
        where: { id: boardId },
        select: { metadata: true },
      });
      const metadata = board?.metadata as { slaPolicyType?: string } | null;
      if (metadata?.slaPolicyType !== 'priority') return null;

      const policy = await this.prisma.boardSlaPolicy.findUnique({
        where: { boardId_priority: { boardId, priority } },
        select: {
          responseHours: true,
          resolutionHours: true,
          businessHoursOnly: true,
          timezone: true,
          workdayStart: true,
          workdayEnd: true,
          isActive: true,
        },
      });
      if (!policy || !policy.isActive) return null;
      const { slaResolutionDue } = computeSlaDueDates(receivedAt, policy);
      return slaResolutionDue;
    } catch (err) {
      logger.warn('[EmailService] Failed to compute SLA resolution due date:', err);
      return null;
    }
  }

  /**
   * Get user info - checks bot registry first, then user table
   * Similar to ConversationService.getUserInfo
   */
  async getUserInfo(userId: string): Promise<UserInfo> {
    // Check if this is a registered bot
    if (isRegisteredBot(userId)) {
      const botInfo = getBotInfo(userId);
      if (botInfo) {
        return botInfo;
      }
    }

    try {
      const user = await this.userRepository.findById(userId);
      if (user) {
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          picture: user.picture || undefined,
        };
      }
    } catch (error) {
      logger.warn(`Failed to lookup user ${userId}:`, error);
    }

    return {
      id: userId,
      name: 'User',
      email: 'user@example.com',
      picture: undefined,
    };
  }
  private async pushVespaJobForMail(
    emailId: string,
    userId: string,
    workspaceId?: string
  ): Promise<void> {
    vespaQueue.addJob({
      schema: mailSchema,
      jobType: 'feed',
      docId: emailId,
      ...(workspaceId ? { workspaceId } : {}),
    }).catch(async (error) => {
      logger.error('[EmailService] Error queuing Vespa job for mail:', error);
      try {
        const vespaLogs = db.vespaInsertionLogs;
        if (vespaLogs) {
          const ws = workspaceId ?? currentWorkspaceId();
          if (!ws) throw new Error('workspaceId required: no tenant context');
          await vespaLogs.create({
            data: {
              status: VespaInsertionStatus.FAILED,
              type: VespaOperationType.INSERT,
              entityId: emailId,
              entityType: mailSchema,
              namespace: NAMESPACE,
              workspaceId: ws,
              errorMessage: `Failed to enqueue Vespa mail job: ${error instanceof Error ? error.message : String(error)}`,
              errorDetails: JSON.stringify(error),
              userId: userId,
              createdAt: new Date(),
            },
          });
        }
      } catch (dbError) {
        logger.error('[EmailService] Failed to log Vespa mail insertion error to database:', dbError);
      }
    });
  }

  private async pushVespaJobForTicket(
    ticketId: string,
    userId: string,
    workspaceId?: string
  ): Promise<void> {
    vespaQueue.addJob({
      schema: ticketSchema,
      jobType: "feed",
      docId: ticketId,
      ...(workspaceId ? { workspaceId } : {}),
    }).catch(async (error) => {
      logger.error('[EmailService] Error queuing Vespa job for ticket:', error);
      try {
        const vespaLogs = db.vespaInsertionLogs;
        if (vespaLogs) {
          const ws = workspaceId ?? currentWorkspaceId();
          if (!ws) throw new Error('workspaceId required: no tenant context');
          await vespaLogs.create({
            data: {
              status: VespaInsertionStatus.FAILED,
              type: VespaOperationType.INSERT,
              entityId: ticketId,
              entityType: ticketSchema,
              namespace: NAMESPACE,
              workspaceId: ws,
              errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
              errorDetails: JSON.stringify(error),
              userId: userId,
              createdAt: new Date(),
            },
          });
        }
      } catch (dbError) {
        logger.error('[EmailService] Failed to log Vespa insertion error to database:', dbError);
      }
    });
  }

  async updateExternalInteraction(
    params: UpdateExternalInteractionParams,
  ) {
    const currentEmail = await this.prisma.email.findUnique({
      where: { id: params.emailId },
    });
    if (!currentEmail) throw new Error(`Email ${params.emailId} not found`);

    const currentTicket = params.syncTicket
      ? await this.prisma.ticket.findFirst({
          where: { conversationId: currentEmail.conversationId },
        })
      : null;

    // Subject and body are sealed: whether they changed is decided on digests.
    const [subjectDigest, bodyDigest] = await textDigestsOf('Email', [currentEmail.subject, currentEmail.body], currentEmail.workspaceId);
    const textChanged =
      (params.subject !== undefined && subjectDigest !== plainTextDigest(params.subject)) || bodyDigest !== plainTextDigest(params.body);
    const emailChanged = textChanged || hasExternalInteractionEmailChanged(currentEmail, {
      from: params.from,
      externalThreadId: params.externalThreadId,
      externalMessageId: params.externalMessageId,
      type: params.type,
      sentByUserId: params.sentByUserId ?? null,
      rating: params.rating ?? null,
      clientVersionName: params.clientVersionName ?? null,
      clientVersionCode: params.clientVersionCode ?? null,
    });
    // The title and the description are sealed: whether the new subject / body differs is decided on digests.
    const currentTicketFacts = currentTicket
      ? await readRowFacts('Ticket', currentTicket, { title: { textDigest: derive.textDigest }, description: { textDigest: derive.textDigest } }, currentTicket.workspaceId)
      : undefined;
    const titleChanged =
      !!currentTicket && params.subject !== undefined && currentTicketFacts?.title?.textDigest !== plainTextDigest(params.subject);
    const descriptionChanged =
      !!currentTicket && currentTicketFacts?.description?.textDigest !== createHash('sha256').update(params.body, 'utf8').digest('hex');
    const ticketChanged = titleChanged || descriptionChanged;

    if (!emailChanged && !ticketChanged) return currentEmail;

    const result = await updateExternalInteractionTx(this, emailChanged, params, currentEmail, currentTicket, ticketChanged);

    if (emailChanged) {
      this.pushVespaJobForMail(
        result.email.id,
        params.updatedBy ?? currentTicket?.updatedBy ?? currentEmail.from,
        currentEmail.workspaceId ?? undefined,
      ).catch((error) => {
        logger.error('[EmailService] Failed to reindex updated external interaction', {
          emailId: result.email.id,
          error,
        });
      });
    }

    if (result.ticket && currentTicket) {
      this.pushVespaJobForTicket(
        result.ticket.id,
        params.updatedBy ?? currentTicket.updatedBy,
        result.ticket.workspaceId,
      ).catch((error) => {
        logger.error('[EmailService] Failed to reindex updated external ticket', {
          ticketId: result.ticket!.id,
          error,
        });
      });
      void messageMetadataService
        .syncInitialMessageMd(result.ticket.conversationId)
        .catch((error) => {
          logger.warn('[EmailService] Failed to sync edited external ticket metadata', {
            ticketId: result.ticket!.id,
            error,
          });
        });
      void emitTicketUpdated({
        ticket: result.ticket as TicketLike,
        changes: {
          // Sealed: the changes are reported without the text (the automation re-reads the ticket).
          ...(titleChanged && { title: {} }),
          ...(descriptionChanged && { description: {} }),
        },
        performedById: params.updatedBy ?? null,
      });
    }

    return result.email;
  }

  /**
   * Fire-and-forget: run the description-generator on the email body and update
   * the ticket's description column when it resolves. Never throws. Ticket row
   * stays with the raw body if the AI call fails or times out, so webhook
   * ingestion is never blocked by AI availability.
   */
  private async enrichTicketDescription(params: {
    ticketId: string;
    /** Plain incoming text, or a stored email's sealed body / subject (demerge). */
    emailBody: string | UnreadableString;
    emailSubject: string | UnreadableString;
    userId: string;
    channelId: string;
    workspaceId: string;
  }): Promise<void> {
    const { ticketId, emailBody, emailSubject, userId, channelId, workspaceId } = params;
    let updatedTicket;
    try {
      // Through the egress gateway, plain or sealed context alike; the description comes back sealed.
      const description = await generateDescriptionUnreadable({ rawContext: emailBody, title: emailSubject }, { userId, channelId, workspaceId });
      if (!description) return;

      updatedTicket = await this.prisma.ticket.update({
        where: { id: ticketId },
        data: { description, updatedBy: userId },
      });

      // Re-index so search reflects the cleaned description.
      this.pushVespaJobForTicket(ticketId, userId).catch((error) => {
        // Swallowing this leaves search permanently stale for the ticket.
        logger.error('ticket_vespa_reindex_failed', { ticketId, userId, error });
      });
      logger.info(`[EmailService] Ticket description enriched`, { ticketId });
    } catch (error) {
      logger.warn('[EmailService] Ticket description enrichment failed — keeping raw body', {
        ticketId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return;
    }

    // Description is now persisted. Refresh the denormalised markdown
    // projections so the UI / AI consumers see the enriched version instead of
    // the raw email body. Failures here don't roll back the description — they
    // just leave the md stale, which will self-heal on the next ticket update.
    try {
      await syncConversationTicketMdFromPrismaTicket(this.prisma, updatedTicket);
      if (updatedTicket.conversationId) {
        await messageMetadataService.syncInitialMessageMd(updatedTicket.conversationId);
      }
    } catch (error) {
      logger.warn('[EmailService] Ticket description enriched but md sync failed', {
        ticketId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async notifyAssigneeOfReply(params: {
    ticketId: string;
    conversationId: string;
    channelId: string;
    workspaceId: string | undefined;
    /** Shown as the message when plain; a sealed one (desk Gmail) is not: the ticket's id is shown instead. */
    emailSubject: string | UnreadableString;
    emailFrom: string;
    emailId: string;
  }): Promise<void> {
    const { ticketId, conversationId, channelId, workspaceId, emailSubject, emailFrom, emailId } =
      params;

    try {
      const ticket = await this.prisma.ticket.findUnique({
        where: { id: ticketId },
        select: { assignedTo: true, xyneId: true },
      });
      const assignedTo = ticket?.assignedTo;
      if (!assignedTo) return;

      // Resolve assignedTo to concrete recipient user ids.
      let recipientIds: string[];
      if (assignedTo.startsWith('group:')) {
        const groupId = assignedTo.slice('group:'.length);
        const group = await repositories.userGroups.findWithMappings(groupId);
        recipientIds = (group?.userGroupMappings ?? [])
          .map(m => m.user?.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
      } else {
        recipientIds = [assignedTo.replace(/^user:/, '')];
      }

      // Skip the sender: don't notify an assignee about a reply they sent.
      const senderUser = await this.prisma.user.findFirst({
        where: { email: emailFrom },
        select: { id: true },
      });
      if (senderUser) {
        recipientIds = recipientIds.filter(id => id !== senderUser.id);
      }
      if (recipientIds.length === 0) {
        return;
      }

      const actionUrl = ticket?.xyneId
        ? `/${workspaceId ?? ''}/support/${channelId}/${ticket.xyneId}`
        : `/${workspaceId ?? ''}/support/${channelId}`;

      await Promise.all(
        recipientIds.map(userId =>
          notificationService.createNotification(userId, {
            type: NotificationType.EMAIL_REPLY_RECEIVED,
            title: 'New reply on your ticket',
            message: typeof emailSubject === 'string' ? emailSubject : (ticket?.xyneId ?? 'New reply'),
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: { conversationId, emailId, from: emailFrom },
          }),
        ),
      );
    } catch (error) {
      logger.error('[EmailService] Failed to notify assignee of reply', {
        ticketId,
        conversationId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async triggerAutoDraft(params: {
    ticketId: string;
    conversationId: string;
    channelId: string;
    /** Plain incoming text, or the stored (sealed) subject / body (re-trigger). */
    emailSubject: string | UnreadableString;
    emailBody: string | UnreadableString;
    /**
     * The thread has no email on it yet, so the draft OPENS the
     * correspondence instead of replying to it.
     */
    openingEmail?: boolean;
    /** Already-loaded channel preference, so the caller's gate is not re-read. */
    preference?: Awaited<ReturnType<EmailChannelPreferenceRepository['findByChannelId']>>;
  }): Promise<void> {
    const { ticketId, conversationId, channelId, emailSubject, emailBody } = params;
    const startTime = Date.now();

    logger.info('[AutoDraft] start', {
      mode: 'autodraft',
      ticketId,
      conversationId,
      channelId,
      ...(typeof emailSubject === 'string' && { subjectLen: emailSubject.length }),
      ...(typeof emailBody === 'string' && { bodyLen: emailBody.length }),
    });

    const preference =
      params.preference ?? (await this.emailChannelPreferenceRepository.findByChannelId(channelId));
    if (preference?.autoDraftMode !== AutoDraftMode.DRAFT) {
      logger.info('[AutoDraft] skip: auto-draft not enabled for channel', {
        mode: 'autodraft',
        ticketId,
        channelId,
        autoDraftMode: preference?.autoDraftMode ?? 'unset',
        durationMs: Date.now() - startTime,
      });
      return;
    }

    const personaUserId = preference.ownerUserId;
    if (!personaUserId) {
      logger.info('[AutoDraft] skip: no desk owner configured', {
        mode: 'autodraft',
        ticketId,
        channelId,
        durationMs: Date.now() - startTime,
      });
      return;
    }

    const persona = await this.userRepository.findById(personaUserId);
    if (!persona?.email) {
      logger.warn('[AutoDraft] skip: desk owner has no email', {
        mode: 'autodraft',
        ticketId,
        channelId,
        ownerUserId: personaUserId,
        durationMs: Date.now() - startTime,
      });
      return;
    }

    const userInfo: AgentUserInfo = {
      userId: persona.id,
      userName: persona.name || 'Support',
      userEmail: persona.email,
    };

    const signatureCount = await this.prisma.emailSignature.count({
      where: { userId: personaUserId },
    });
    
    const hasDeskSignature = signatureCount > 0;
    const autoDraftAgentSlug = preference.autoDraftAgentSlug?.trim() || null;
    const workspaceId = await this.channelRepository.getWorkspaceId(channelId);

    const streamStart = Date.now();
    logger.info('[AutoDraft] stream invoke', {
      mode: 'autodraft',
      ticketId,
      conversationId,
      channelId,
      hasDeskSignature,
      agentSlug: autoDraftAgentSlug ?? 'default',
    });

    await this.setAutoDraftGenerating(conversationId, channelId);

    try {
      const effectiveAgentSlug = autoDraftAgentSlug ?? 'draft-agent';
      // A sealed body (re-trigger) is made text by compose; Claw gets it as stored for now.
      const latestBodyText =
        typeof emailBody === 'string'
          ? htmlToText(emailBody || '', { wordwrap: false }).trim() || emailBody
          : await shapedText(emailBody, { workspaceId, steps: ['stripHtml'] });
      const clawTaskText = params.openingEmail
        ? buildOpeningDraftEmailClawTask({
            userInfo,
            hasDeskSignature,
            ticketTitle: emailSubject,
            ticketDescription: latestBodyText,
            conversationId,
          })
        : buildDraftEmailClawTask({
            userInfo,
            hasDeskSignature,
            emailSubject,
            emailBody: latestBodyText,
            conversationId,
          });
      const clawTask = await unreadableTextValue(clawTaskText, { workspaceId });
      // The callback is accepted only for this run, so an unrecorded run is not dispatched.
      const callbackUrl = `${config.backendUrl.replace(/\/$/, '')}${await registerAutoDraftRun(conversationId, channelId)}`;
      const dispatched = await clawClient.runAgentForAutomation({
        sessionId: randomUUID(),
        agentSlug: effectiveAgentSlug,
        task: clawTask,
        conversationId,
        channelId,
        workspaceId,
        callbackUrl,
      }).then(() => true, () => false);
      if (!dispatched) {
        logger.warn('[AutoDraft] no installed-app webhook for agent — skipping', {
          mode: 'autodraft',
          ticketId,
          conversationId,
          agentSlug: effectiveAgentSlug,
        });
        await this.clearAutoDraftGenerating(conversationId);
        return;
      }
      logger.info('[AutoDraft] claw agent fired via APP_MENTIONED (awaiting callback)', {
        mode: 'autodraft',
        ticketId,
        conversationId,
        agentSlug: effectiveAgentSlug,
        fireDurationMs: Date.now() - streamStart,
      });
      return;
    } catch (error) {
      logger.warn('[AutoDraft] s2s run failed', {
        mode: 'autodraft',
        ticketId,
        agentSlug: autoDraftAgentSlug ?? 'default',
        streamDurationMs: Date.now() - streamStart,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.clearAutoDraftGenerating(conversationId);
      return;
    }
  }

  /**
   * Drop the machine-written opening draft once that email has actually been
   * sent, so the desk agent does not open the ticket to a draft of a mail
   * that already went out. Only the ownerless seed row is touched — a draft a
   * human wrote is their own row and is left alone.
   */
  async discardOpeningAutoDraft(conversationId: string): Promise<void> {
    const seedRun: { draftingChannelId: string | null } = { draftingChannelId: null };
    try {
      // The seed row has no owner, so it is resolved above the caller's scope.
      await discardOpeningAutoDraftSeed(this.prisma, conversationId, seedRun);
    } catch (error) {
      logger.warn('[AutoDraft] failed to discard the opening draft after send', {
        conversationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const { draftingChannelId } = seedRun;
    if (draftingChannelId) await this.stopOpeningDraftRun(conversationId, draftingChannelId);
    if (draftingChannelId && (false as boolean)) await this.stopOpeningDraftRun(conversationId, draftingChannelId);
  }

  /**
   * The opening draft was still being written when its email went out. Deleting
   * the seed row alone leaves the agent drafting a mail nobody will read, with
   * its "working" pill sitting on the thread until the run ends by itself — so
   * stop the run and clear the pill. Best-effort: the mail is already sent.
   *
   * Only reached while the seed says GENERATING, so the run being stopped is the
   * drafting one and not something a person asked the same agent to do here.
   */
  private async stopOpeningDraftRun(conversationId: string, channelId: string): Promise<void> {
    try {
      const preference = await this.emailChannelPreferenceRepository.findByChannelId(channelId);
      // The same agent and persona triggerAutoDraft dispatched the run as.
      const agentSlug = preference?.autoDraftAgentSlug?.trim() || 'draft-agent';
      const channel = await this.prisma.channel.findUnique({ where: { id: channelId }, select: { workspaceId: true } });
      if (!channel) return;
      // Only the drafting agent's run: another agent may be working on this
      // thread for a person, and its run and pill are not ours to touch.
      const drafting = (await listConversationAgentProgress(channel.workspaceId, conversationId)).filter(
        run => run.agentSlug === agentSlug,
      );
      for (const run of drafting) {
        if (!run.sessionId || !preference?.ownerUserId) continue;
        const res = await requestClawAgentCancel({
          conversationId,
          agentSlug,
          userId: preference.ownerUserId,
          sessionId: run.sessionId,
        });
        if (!res.ok) {
          logger.warn('[AutoDraft] could not cancel the opening draft run', {
            conversationId,
            sessionId: run.sessionId,
            status: res.status,
          });
        }
      }
      await clearConversationAgentProgress(
        channel.workspaceId,
        conversationId,
        channelId,
        drafting.map(run => run.agentUserId),
      );
    } catch (error) {
      logger.warn('[AutoDraft] failed to stop the opening draft run after send', {
        conversationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Auto-draft the FIRST email for a ticket that arrived without one.
   *
   * The existing auto-draft only ever fires on an inbound email, so a ticket
   * raised from WhatsApp or the ticket form reached the desk with an empty
   * composer — the one case where the agent has to write from scratch. Same
   * machinery, same per-channel switch (`autoDraftMode = DRAFT`) and same
   * persona; only the task differs. No-ops on a channel without auto-draft,
   * and on a ticket whose thread already has email.
   */
  async triggerOpeningAutoDraft(params: {
    ticketId: string;
    conversationId: string;
    channelId: string;
    /** The ticket's stored (sealed) title. */
    title: UnreadableString;
    description: string;
  }): Promise<void> {
    // Cheapest gate first: almost every ticket in the workspace is created on
    // a channel that is not an email desk at all, and this runs on each one.
    const preference = await this.emailChannelPreferenceRepository.findByChannelId(params.channelId);
    if (preference?.autoDraftMode !== AutoDraftMode.DRAFT) return;

    // Only an email desk has a mailbox to send the draft from; an app or Slack
    // desk with auto-draft on must not get a "first customer email".
    const channel = await this.channelRepository.findById(params.channelId);
    if (channel?.type !== ChannelType.EMAIL) return;

    const existing = await this.prisma.email.findFirst({
      where: { conversationId: params.conversationId },
      select: { id: true },
    });
    if (existing) return;

    await this.triggerAutoDraft({
      ticketId: params.ticketId,
      conversationId: params.conversationId,
      channelId: params.channelId,
      emailSubject: params.title,
      emailBody: params.description,
      openingEmail: true,
      preference,
    });
  }

  /**
   * Public wrapper for re-triggering autodraft generation on an existing ticket.
   * Used by the per-channel AI retrigger endpoint to fill in missing drafts on
   * older tickets that pre-date the feature being enabled. Resolves the latest
   * inbound email on the ticket's conversation and delegates to triggerAutoDraft.
   * No-ops when ticket / email / autodraft config is missing.
   */
  async retriggerAutoDraftForTicket(ticketId: string, jobChannelId?: string): Promise<boolean> {
    const ticket = await this.prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { id: true, conversationId: true, channelId: true },
    });
    if (!ticket) return false;
    // A job names the channel it was queued for: a ticket that is not in that channel is left alone.
    if (jobChannelId && ticket.channelId !== jobChannelId) {
      logger.warn('[AutoDraft] ticket is not in the channel the job names, skipping', {
        ticketId,
        ticketChannelId: ticket.channelId,
        jobChannelId,
      });
      return false;
    }

    const email = await this.prisma.email.findFirst({
      where: { conversationId: ticket.conversationId },
      orderBy: { createdAt: 'desc' },
      select: { subject: true, body: true },
    });
    if (!email) return false;

    await this.triggerAutoDraft({
      ticketId: ticket.id,
      conversationId: ticket.conversationId,
      channelId: ticket.channelId,
      emailSubject: email.subject,
      emailBody: email.body,
    });
    return true;
  }

  private async setAutoDraftGenerating(conversationId: string, channelId: string): Promise<void> {
    try {
      // The seed row has no owner, so it runs above the caller's own scope.
      await markAutoDraftSeedGenerating(this.prisma, this.channelRepository, conversationId, channelId);
    } catch (error) {
      logger.warn('[AutoDraft] failed to mark GENERATING', {
        mode: 'autodraft',
        conversationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async clearAutoDraftGenerating(conversationId: string): Promise<void> {
    try {
      // The seed row is ownerless, so it is resolved above the caller's own scope.
      await clearAutoDraftSeedGenerating(this.prisma, conversationId);
    } catch (error) {
      logger.warn('[AutoDraft] failed to clear GENERATING', {
        mode: 'autodraft',
        conversationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async persistAutoDraft(params: {
    conversationId: string;
    channelId: string;
    summary: string;
    ticketId?: string;
    sessionId?: string;
    /**
     * Whether `sessionId` refers to a local workflowExecution row that should be
     * tagged as the autodraft session. True only for the inline xyneAIStream
     * path. The Claw webhook path passes a claw-auth sessionId that does NOT
     * live in our DB, so tagging is skipped to avoid a doomed update.
     */
    tagSession?: boolean;
  }): Promise<void> {
    const { conversationId, channelId, summary, ticketId, sessionId, tagSession } = params;

    if (!summary.trim()) {
      logger.warn('[AutoDraft] skip persist: empty summary', {
        mode: 'autodraft',
        ticketId,
        conversationId,
        sessionId,
      });
      await this.clearAutoDraftGenerating(conversationId);
      return;
    }

    const cleanedSummary = stripCitationBlock(summary).replace(CLF_TOKEN_RE, '');
    const html = await marked.parse(cleanedSummary);
    const now = new Date();
    try {
      const existingSeed = await this.prisma.emailDraft.findFirst({
        where: { conversationId, userId: null },
        select: { id: true },
      });
      if (!existingSeed) {
        const latest = await this.prisma.email.findFirst({
          where: { conversationId },
          orderBy: { createdAt: 'desc' },
          select: { id: true, type: true },
        });
        const alreadySent =
          !!latest &&
          [EmailType.COMPOSE, EmailType.REPLY, EmailType.REPLY_ALL].includes(latest.type as EmailType);
        if (alreadySent) {
          logger.info('[AutoDraft] skip persist: the email was already sent while drafting', {
            mode: 'autodraft',
            ticketId,
            conversationId,
            sessionId,
          });
          return;
        }
      }
      if (existingSeed) {
        await this.prisma.emailDraft.update({
          where: { id: existingSeed.id },
          data: { draftContent: html, channelId, autoDraftStatus: AutoDraftStatus.READY, updatedAt: now },
        });
      } else {
        const workspaceId = await this.channelRepository.getWorkspaceId(channelId);
        await this.prisma.emailDraft.create({
          data: {
            conversationId,
            channelId,
            workspaceId,
            userId: null,
            draftContent: html,
            autoDraftStatus: AutoDraftStatus.READY,
          },
        });
      }
      logger.info('[AutoDraft] draft persisted', {
        mode: 'autodraft',
        ticketId,
        conversationId,
        sessionId,
        htmlLen: html.length,
      });
    } catch (error) {
      logger.error('[AutoDraft] persist failed', {
        mode: 'autodraft',
        ticketId,
        conversationId,
        sessionId,
        error: error,
      });
      return;
    }

    if (sessionId && tagSession) {
      try {
        await this.prisma.workflowExecution.update({
          where: { id: sessionId },
          data: { tag: 'autodraft' },
        });
        logger.info('[AutoDraft] session tagged', {
          mode: 'autodraft',
          ticketId,
          sessionId,
        });
      } catch (error) {
        logger.warn('[AutoDraft] session tagging failed', {
          mode: 'autodraft',
          ticketId,
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    logger.info('[AutoDraft] done', {
      mode: 'autodraft',
      ticketId,
      conversationId,
      sessionId,
      summaryLen: summary.length,
    });
  }

  /**
   * Private utility function to create attachment entries for email
   */
  private async createEmailAttachments(
    emailId: string,
    conversationId: string,
    channelId: string | null,
    userId: string,
    workspaceId: string,
    uploadedFiles: UploadedFileResult[]
  ): Promise<void> {
    if (!uploadedFiles || uploadedFiles.length === 0) {
      return;
    }

    const attachmentData: CreateMessageAttachmentInput[] = uploadedFiles.map((file) => ({
      entityId: emailId,
      entityType: AttachmentEntityType.EMAIL,
      originalFilename: file.originalName,
      size: file.fileSize,
      mimetype: file.mimeType,
      ...(file.attachmentId && { id: file.attachmentId }),
      url: file.fileUrl,
      thumbnailUrl: file.thumbnailUrl,
      width: file.width,
      height: file.height,
      uploadedByUserId: userId,
      createdBy: userId,
      storageProvider: config.fileStorage.provider,
      conversationId: conversationId,
      channelId: channelId,
      workspaceId: workspaceId,
      metadata: file.metadata || {},
    }));

    await this.messageAttachmentRepository.createMany(attachmentData);
  }

  /**
   * Create new conversation with empty message, ticket, and email entry.
   * Creates conversation first, then ticket, then message.
   * Ensures channel type is set to EMAIL and broadcasts the new conversation.
   */
  async createConversationWithEmail(params: CreateConversationWithEmailParams) {
    const {
      channelId,
      boardId: passedBoardId, // boardId passed from ExternalSource
      userId,
      emailSubject,
      emailBody,
      emailTo,
      emailFrom,
      emailCc = [],
      emailBcc = [],
      emailReplyTo = [],
      externalThreadId,
      externalMessageId,
      externalSourceId,
      rfcMessageId,
      ticketMetadata,
      uploadedFiles = [],
      receivedAt,
      emailType = EmailType.DEFAULT,
      sentByUserId,
      rating,
      clientVersionName,
      clientVersionCode,
      scopeFieldValues,
      deferChannelSideEffects = false,
      skipAutoAssignment = false,
      onThreadCommitted,
    } = params;
    const normalizedRfcMessageId = normalizeRfcMessageId(rfcMessageId);

    // Check if channel exists and get projectId
    const channel = await this.channelRepository.findById(channelId);
    if (!channel) {
      throw new Error('Channel not found');
    }

    // If channel type is not a desk type, set it to EMAIL
    if (!isDeskChannelType(channel.type)) {
      await this.channelRepository.update(channelId, {
        type: ChannelType.EMAIL,
      });
    }

    // Fetch boardId from EmailChannelPreference table
    const emailChannelPreference = await this.emailChannelPreferenceRepository.findByChannelId(channelId);

    // Priority: passedBoardId (explicit, from request) > emailChannelPreference.boardId (admin default) > ChannelBoardMapping (isDefault or oldest)
    let configuredBoardId = passedBoardId || emailChannelPreference?.boardId;

    if (!configuredBoardId) {
      logger.warn(`[EmailService] EmailChannelPreference missing boardId for channel ${channelId}, falling back to ChannelBoardMapping`);
      const resolved = await resolveChannelDefaultBoard(this.prisma, channelId);
      configuredBoardId = resolved?.boardId;
    }

    if (!configuredBoardId) {
      logger.error(`[EmailService] No board found for channel ${channelId}`);
      throw new Error(`EmailChannelPreference must have a boardId configured. Channel: ${channelId}. Please configure boardId in email_channel_preferences table.`);
    }

    // Validate that the configured boardId exists
    const configuredBoard = await this.boardRepository.findById(configuredBoardId);
    if (!configuredBoard) {
      logger.error(`[EmailService] Configured boardId ${configuredBoardId} not found in database`);
      throw new Error(`Configured boardId ${configuredBoardId} not found in database. Please verify email_channel_preferences.boardId points to a valid board.`);
    }

    const projectId = configuredBoard.projectId;

    const boardId = configuredBoardId;
    logger.info(`[EmailService] Using configured boardId ${boardId} from EmailChannelPreference table`);

    // Validate that board has stages before creating conversation
    const stages = await this.prisma.stage.findMany({
      where: {
        boardId: boardId
      },
      orderBy: {
        sequenceNumber: 'asc'
      }
    });

    if (!stages || stages.length === 0) {
      throw new Error(`No stages found for board ${boardId}. Board must have at least one stage.`);
    }

    const firstStage = stages[0];

    // Get assignee user group from EmailChannelPreference (already fetched above)
    const groupId = emailChannelPreference?.assigneeUserGroupId;

    let userGroup = null;
    if (groupId) {
      userGroup = await this.prisma.userGroup.findUnique({
        where: { id: groupId },
        select: { id: true },
      });
    }

    // Derive ticket priority outside the transaction so we can look up the SLA policy.
    const ticketFields = newEmailTicketFields(emailSubject ?? '', params);
    const slaResolutionDue = await this.getSlaResolutionDue(
      boardId,
      ticketFields.priority,
      receivedAt ?? new Date(),
    );

    // Create conversation + email + ticket in a single transaction.
    // Email has @@unique on externalMessageId — if a duplicate notification arrives
    // concurrently, the transaction rolls back everything (no orphaned tickets).
    let txResult: { conversation: any; ticket: any; email: any };
    try {
      txResult = await createConversationWithEmailTx(this, channelId, userId, channel, receivedAt, emailType, emailSubject, emailBody, emailTo, emailFrom, emailCc, emailBcc, emailReplyTo, externalThreadId, externalMessageId, sentByUserId, normalizedRfcMessageId, rating, clientVersionName, clientVersionCode, externalSourceId, projectId, boardId, firstStage, slaResolutionDue, userGroup, groupId, ticketMetadata, ticketFields, deferChannelSideEffects);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        await this.emailRepository.backfillRfcMessageIdByExternalMessageId(
          channelId,
          externalMessageId,
          normalizedRfcMessageId,
        );
        logger.warn(`[EmailService] Duplicate externalMessageId skipped: ${externalMessageId}`);
        return { isDuplicate: true };
      }
      throw err;
    }
    const { conversation, ticket, email } = txResult;
    await onThreadCommitted?.();

    // Direct DB ticket create bypasses Zero side-effects — invalidate the
    // channel's label unread counts so sidebar badges refresh.
    if (!deferChannelSideEffects) websocketService.broadcastLabelUnreadCountsUpdate(channelId);

    // --- Side effects (outside transaction) ---

    // Direct DB insert bypasses Zero side-effects, so dispatch the EMAIL app event ourselves.
    void dispatchEmailEventForEmailId(email.id);

    void emitDomainEvent(
      {
        type: TICKET_CREATED_EVENT,
        payload: {
          ticketId: ticket.id,
          scope: {
            boardId: ticket.boardId ?? null,
            projectId: ticket.projectId ?? null,
            channelId: ticket.channelId ?? null,
          },
        },
      },
      ticket.workspaceId,
    ).catch((err: unknown) => logger.error(`[EmailService] TICKET_CREATED emit failed for ticket ${ticket.id}:`, err));

    if (ticket.userGroupId) {
      void emitTicketUpdated({
        ticket,
        changes: { userGroupId: { previousValue: null, newValue: ticket.userGroupId } },
        performedById: userId,
      });
    }

    this.pushVespaJobForTicket(ticket.id, userId, channel.workspaceId).catch(error => {
      logger.error(`[EmailService] Error pushing Vespa job for ticket ${ticket.id}:`, error);
    });

    // Ticket-creating mail only: DEFAULT (inbound) and COMPOSE (outbound-new).
    // Fire-and-forget — a failure leaves the ticket with no related tickets, no retry.
    if (emailType === EmailType.DEFAULT || emailType === EmailType.COMPOSE) {
      ticketDuplicateService.persistDuplicateReferences({
        ticketId: ticket.id,
        ticketCreatedBy: ticket.createdBy,
        // The incoming subject as text (the stored title is sealed and cannot be searched on).
        title: emailSubject ?? ticket.title,
        description: ticket.description,
        projectId: ticket.projectId,
        userId,
        channelId,
        scopeFieldValues,
      }).catch((error: unknown) => {
        logger.error('[EmailService] Failed to persist duplicate references for ticket', {
          ticketId: ticket.id,
          error,
        });
      });
    }

    // Enqueue AI classification as a Redis worker job
    await emailClassificationQueue.getQueue().add('classify', {
      ticketId: ticket.id,
      channelId,
      emailId: email.id,
      groupId: groupId ?? null,
      ...(skipAutoAssignment && { runAssignment: false }),
    }).catch((err: unknown) => {
      logger.error(`[Classification] Failed to enqueue classification job for ticket ${ticket.id}`, err);
    });

    // Enqueue tag generation for this email (fire-and-forget — must not block ingestion).
    // Priority 1 (high) so live inbound emails are always processed before bulk historical fetches.
    // Skip social media channels — DMs and reviews are short texts that don't benefit from LLM tagging.
    if (config.enableTagGenerationPipeline && channel.type !== ChannelType.SOCIAL_MEDIA) {
      void tagGenerationPipeline.addGenerationJob({
        sourceId: email.id,
        sourceType: DESK_EMAIL_SOURCE_TYPE,
        workspaceId: channel.workspaceId,
        configKey: deskEmailConfigKey(channelId),
      }, 2).then((jobId) => {
        logger.info(`[TagFramework] Enqueued tag generation job ${jobId} for email ${email.id}`);
      }).catch((err: unknown) => {
        logger.error(`[TagFramework] Failed to enqueue tag generation job for email ${email.id}`, err);
      });
    }

    // Fire-and-forget: enrich the ticket description via the AI agent. Never
    // blocks ingestion; ticket keeps the raw email body if this fails or times out.
    void this.enrichTicketDescription({
      ticketId: ticket.id,
      emailBody,
      emailSubject,
      userId,
      channelId,
      workspaceId: ticket.workspaceId,
    });

    void this.triggerAutoDraft({
      ticketId: ticket.id,
      conversationId: conversation.conversationId,
      channelId,
      emailSubject,
      emailBody,
    });

    // Create message with ticket
    const messageData: CreateMessageInput = {
      conversationId: conversation.conversationId,
      senderId: userId,
      content: '',
      hasAttachment: true,
      metadata: {
        ticketId: ticket.id,
      },
    };

    const message = await this.messageRepository.create(messageData);

    // Update conversation with real initial message ID
    await this.conversationRepository.update(conversation.conversationId, {
      initialMessageId: message.messageId,
      ticketId: ticket.id
    });
    await messageMetadataService.syncInitialMessageMd(conversation.conversationId);


    this.pushVespaJobForMail(email.id, userId, channel.workspaceId).catch(error => {
      logger.error(`[EmailService] Error pushing Vespa job for mail ${email.id}:`, error);
    });

    // Create MessageAttachment entries for email attachments
    await this.createEmailAttachments(email.id, conversation.conversationId, conversation.channelId, userId, channel.workspaceId, uploadedFiles);

    // Process Google Meet links from email body and send to SAM 
    try {
      const zohoTicketId = ticketMetadata?.ticketId as string | undefined;
      const meetResult = await processMeetLinksFromEmail(
        meetLinkText(emailBody, params.meetLinks),
        ticket.xyneId,
        channel.workspaceId,
        externalThreadId,
        zohoTicketId
      );
      if (meetResult.processed > 0) {
        logger.info('[EmailService] Processed Google Meet links', {
          xyneTicketId: ticket.xyneId,
          meetCodes: meetResult.meetCodes,
          hasZohoTicketId: !!zohoTicketId,
        });
      }
    } catch (error) {
      // Don't fail email processing if meet link extraction fails
      logger.error('[EmailService] Failed to process meet links', {
        error: error instanceof Error ? error.message : 'Unknown error',
        xyneTicketId: ticket.xyneId,
      });
    }

    // Update channel last activity
      if (!deferChannelSideEffects) await this.channelRepository.updateLastActivity(channelId);

      // Get sender info
      const senderInfo = await this.getUserInfo(userId);

      // Broadcast new conversation via WebSocket
      const conversationMessage = {
        conversationId: conversation.conversationId,
        channelId,
        messageId: message.messageId,
        senderId: senderInfo.id,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: openForSocket(message.content),
        msgType: message.msgType,
        hasAttachment: message.hasAttachment,
        attachments: [],
        createdAt: message.createdAt,
      };

      // Real-time broadcast via WebSocket. A historical import has no live
      // conversation to announce, and `ingestEmailThread` sends neither of these.
      if (!deferChannelSideEffects) {
        await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);

        // Also broadcast via Redis for horizontal scaling
        await redisService.broadcastMessageToSession(channelId, conversationMessage);
      }

    return {
      conversation,
      message,
      ticket,
      email,
      channel,
      senderInfo,
    };
  }

  /**
   * Add email entry to existing conversation
   * Just creates an email record, nothing else
   */
  async addEmailToConversation(params: AddEmailToConversationParams) {
    try {
      const {
        conversationId,
        emailSubject,
        emailBody,
        emailTo,
        emailFrom,
        emailCc = [],
        emailBcc = [],
        emailReplyTo = [],
        externalThreadId,
        externalMessageId,
        externalSourceId,
        rfcMessageId,
        emailType = EmailType.DEFAULT,
        sentByUserId,
        rating,
        clientVersionName,
        clientVersionCode,
        uploadedFiles = [],
        receivedAt,
        deferChannelSideEffects = false,
      } = params;

      // Validate conversation exists
      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        throw new Error('Conversation not found');
      }

      // Get channel and check if type is a desk type, if not set it to EMAIL
      const channel = await this.channelRepository.findById(conversation.channelId);
      if (channel && !isDeskChannelType(channel.type)) {
        await this.channelRepository.update(conversation.channelId, {
          type: ChannelType.EMAIL,
        });
      }

      // Create email entry
      const emailData = {
        type: emailType,
        subject: emailSubject,
        body: emailBody,
        to: emailTo,
        from: emailFrom,
        cc: emailCc,
        bcc: emailBcc,
        replyTo: emailReplyTo,
        conversationId: conversationId,
        channelId: conversation.channelId,
        externalThreadId: externalThreadId,
        externalMessageId: externalMessageId,
        rfcMessageId,
        sentByUserId,
        rating,
        clientVersionName,
        clientVersionCode,
        ...(receivedAt && { createdAt: receivedAt }),
      };

      // When an app-desk source link is requested, the Email upsert and the
      // link write share one transaction so neither can be lost on its own.
      const email = externalSourceId ? await addEmailToConversationTx(this, emailData, externalMessageId, externalThreadId, externalSourceId, channel?.workspaceId ?? undefined) : await this.emailRepository.create(emailData);
      if (!deferChannelSideEffects) void this.channelRepository.updateLastActivity(conversation.channelId);

      // Direct DB insert bypasses Zero side-effects, so dispatch the EMAIL app event ourselves.
      void dispatchEmailEventForEmailId(email.id);

      const ticketRow = await this.prisma.ticket.findFirst({
        where: { conversationId },
        select: { id: true, lastEmailAt: true },
      });

      if (ticketRow) {
        if (receivedAt && receivedAt > ticketRow.lastEmailAt) {
          await advanceLastEmailAt(this.prisma, { ticketId: ticketRow.id }, receivedAt);
        }

        await syncTicketEmailCount(this.prisma, conversationId);
        if (!deferChannelSideEffects) websocketService.broadcastLabelUnreadCountsUpdate(conversation.channelId);

        const previousLatest = await this.prisma.email.findFirst({
          where: { conversationId, id: { not: email.id } },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });

        if (previousLatest) {
          const caughtUpUsers = await this.prisma.emailRead.findMany({
            where: {
              ticketId: ticketRow.id,
              lastReadEmailId: previousLatest.id,
            },
            select: { userId: true },
          });
          if (caughtUpUsers.length > 0) {
            await incrementUnreadForCaughtUpUsers(
              this.prisma,
              conversation.channelId,
              caughtUpUsers.map(r => r.userId),
            );
          }

          if (!deferChannelSideEffects) {
            void this.notifyAssigneeOfReply({
              ticketId: ticketRow.id,
              conversationId,
              channelId: conversation.channelId,
              workspaceId: channel?.workspaceId,
              emailSubject,
              emailFrom,
              emailId: email.id,
            });
          }
        }

        this.pushVespaJobForTicket(
          ticketRow.id,
          conversation.createdBy,
          channel?.workspaceId,
        ).catch(error => {
          logger.error(`[EmailService] Error pushing Vespa job for ticket ${ticketRow.id}:`, error);
        });
      }

      this.pushVespaJobForMail(email.id, conversation.createdBy, channel?.workspaceId).catch(error => {
        logger.error(`[EmailService] Error pushing Vespa job for mail ${email.id}:`, error);
      });

      if (config.enableTagGenerationPipeline && channel?.workspaceId && channel.type !== ChannelType.SOCIAL_MEDIA) {
        void tagGenerationPipeline.addGenerationJob({
          sourceId: email.id,
          sourceType: DESK_EMAIL_SOURCE_TYPE,
          workspaceId: channel.workspaceId,
          configKey: deskEmailConfigKey(conversation.channelId),
        }, 2).then((jobId) => {
          logger.info(`[TagFramework] Enqueued tag generation job ${jobId} for email ${email.id}`);
        }).catch((err: unknown) => {
          logger.error(`[TagFramework] Failed to enqueue tag generation for email ${email.id}`, err);
        });
      }

      // Create MessageAttachment entries for email attachments
      if (!channel?.workspaceId) {
        throw new Error(`workspaceId required: channel not found for email ${email.id} attachments`);
      }
      await this.createEmailAttachments(email.id, conversation.conversationId, conversation.channelId, conversation.createdBy, channel.workspaceId, uploadedFiles);

      if (ticketRow) {
        void this.triggerAutoDraft({
          ticketId: ticketRow.id,
          conversationId,
          channelId: conversation.channelId,
          emailSubject,
          emailBody,
        });
      }

      // Process Google Meet links from reply email body and send to SAM service
      try {
        // Get ticket associated with this conversation to get xyneTicketId, workspaceId, and zohoTicketId
        const ticket = await repositories.tickets.findByConversationIdForMeet(conversationId);

        if (ticket?.xyneId && ticket?.workspaceId) {
          // Extract zohoTicketId from ticket metadata (optional)
          const ticketMetadata = ticket.metadata as Record<string, unknown> | null;
          const zohoTicketId = ticketMetadata?.ticketId as string | undefined;
          
          const meetResult = await processMeetLinksFromEmail(
            meetLinkText(emailBody, params.meetLinks),
            ticket.xyneId,
            ticket.workspaceId,
            externalThreadId,
            zohoTicketId
          );
          if (meetResult.processed > 0) {
            logger.info('[EmailService] Processed Google Meet links from reply', {
              xyneTicketId: ticket.xyneId,
              meetCodes: meetResult.meetCodes,
              hasZohoTicketId: !!zohoTicketId,
            });
          }
        }
      } catch (error) {
        // Don't fail email processing if meet link extraction fails
        logger.error('[EmailService] Failed to process meet links from reply', {
          error: error instanceof Error ? error.message : 'Unknown error',
          conversationId,
        });
      }

      return {
        email,
        conversation,
      };
    } catch (error) {
      logger.warn('Error in addEmailToConversation:', error);
      throw error;
    }
  }

  /**
   * Create new conversation and ticket from existing email data
   * Used for demerge operation to create a new ticket from a demerged email
   */
  async createConversationFromEmail(params: CreateConversationFromEmailParams) {
    const {
      channelId,
      userId,
      ticketTitle,
      emailSubject,
      emailBody,
      projectId,
      boardId,
      stageName,
      userGroupId,
      ticketMetadata,
    } = params;

    // Check if channel exists
    const channel = await this.channelRepository.findById(channelId);
    if (!channel) {
      throw new Error('Channel not found');
    }

    // If channel type is not a desk type, set it to EMAIL
    if (!isDeskChannelType(channel.type)) {
      await this.channelRepository.update(channelId, {
        type: ChannelType.EMAIL,
      });
    }

    // Step 1: Create conversation
    const conversationData: CreateConversationInput = {
      channelId,
      createdBy: userId,
      initialMessageId: 'temp',
    };

    const conversation = await this.conversationRepository.create(conversationData);

    // Step 2: Create ticket in a transaction.
    // Priority and SLA deadline outside the transaction so a slow lookup never holds an open DB transaction.
    const ticketPriority = await derivePriorityFromSealedSubject(ticketTitle, channel.workspaceId);
    const slaResolutionDue = await this.getSlaResolutionDue(boardId, ticketPriority, new Date());
    const ticket = await createConversationFromEmailTx(this, projectId, ticketTitle, emailBody, userId, conversation, channelId, channel, boardId, stageName, ticketPriority, slaResolutionDue, userGroupId, ticketMetadata);

    websocketService.broadcastLabelUnreadCountsUpdate(channelId);

    this.pushVespaJobForTicket(ticket.id, userId, channel.workspaceId).catch(error => {
      logger.error(`[EmailService] Error pushing Vespa job for ticket ${ticket.id}:`, error);
    });

    void emitDomainEvent(
      {
        type: TICKET_CREATED_EVENT,
        payload: {
          ticketId: ticket.id,
          scope: {
            boardId: ticket.boardId ?? null,
            projectId: ticket.projectId ?? null,
            channelId: ticket.channelId ?? null,
          },
        },
      },
      ticket.workspaceId,
    ).catch((err: unknown) => logger.error(`[EmailService] TICKET_CREATED emit failed for ticket ${ticket.id}:`, err));

    if (ticket.userGroupId) {
      void emitTicketUpdated({
        ticket: ticket as TicketLike,
        changes: { userGroupId: { previousValue: null, newValue: ticket.userGroupId } },
        performedById: userId,
      });
    }

    // Fire-and-forget enrichment — same pattern as createConversationWithEmail.
    void this.enrichTicketDescription({
      ticketId: ticket.id,
      emailBody,
      emailSubject,
      userId,
      channelId,
      workspaceId: ticket.workspaceId,
    });

    // Auto-assign ticket if userGroupId is provided
    if (userGroupId && boardId) {
      try {
        const boardRow = await this.prisma.board.findUnique({ where: { id: boardId }, select: { metadata: true } });
        const boardMetadata = boardRow?.metadata as BoardMetadata | undefined;

        if (
          (Array.isArray(boardMetadata?.assignmentRoles) && boardMetadata!.assignmentRoles!.length > 0)
          || boardMetadata?.fullRoleAssignment === true
        ) {
          const fullRoles = await ticketAssignmentService.assignFullRolesToTicket({
            ticketId: ticket.id,
            userGroupId,
            boardId,
            createdBy: userId,
            projectId: ticket.projectId,
            channelId,
          });
          const primaryUserId = primaryUserIdOf(fullRoles);
          if (primaryUserId) {
            const updatedTicket = await this.prisma.ticket.update({
              where: { id: ticket.id },
              data: { assignedTo: primaryUserId },
            });
            await syncConversationTicketMdFromPrismaTicket(this.prisma, updatedTicket);

            try {
              await syncUserWorkload(primaryUserId, userGroupId, boardId, userId);
              logger.info(`[EmailService] Synced workload for user ${primaryUserId}`);
            } catch (workloadError) {
              logger.error('[EmailService] Error syncing workload:', workloadError);
            }
          }
        } else {
          await queueTicketForAutoAssign({ ticketId: ticket.id, userGroupId, source: 'Demerge' });
        }
      } catch (error) {
        logger.error('[EmailService] Auto-assignment failed:', error);
      }
    }

    // Step 3: Create message with ticket
    const messageData: CreateMessageInput = {
      conversationId: conversation.conversationId,
      senderId: userId,
      content: '',
      hasAttachment: true,
      metadata: {
        ticketId: ticket.id,
      },
    };

    const message = await this.messageRepository.create(messageData);

    // Update conversation with real initial message ID
    await this.conversationRepository.update(conversation.conversationId, {
      initialMessageId: message.messageId,
      ticketId: ticket.id
    });
    await messageMetadataService.syncInitialMessageMd(conversation.conversationId);

    //Update channel last activity
    await this.channelRepository.updateLastActivity(channelId);

    return {
      conversation,
      message,
      ticket,
      channel,
    };
  }

  /**
   * Records the timestamp of the first outbound agent reply on a ticket.
   *
   * Sets `firstRespondedAt` on every ticket linked to `conversationId` where
   * it is not yet set. The write is idempotent — subsequent replies are no-ops.
   *
   * This method is intentionally independent of any caller transaction: an SLA
   * tracking failure must never roll back or block the reply that triggered it.
   * Errors are logged at ERROR level and swallowed.
   */
  async recordFirstResponse(conversationId: string, respondedAt: Date): Promise<void> {
    try {
      await this.prisma.ticket.updateMany({
        where: { conversationId, firstRespondedAt: null },
        data: { firstRespondedAt: respondedAt },
      });
    } catch (err) {
      logger.error('[EmailService.recordFirstResponse] Failed to record first response time', {
        conversationId,
        respondedAt,
        err,
      });
    }
  }

  /**
   * Records an EMAIL_SENT activity on every ticket linked to `conversationId`
   * for a MANUAL agent send (reply / reply-all / compose). Automation sends
   * (sendReplyOnConversation) have no acting user and must not call this —
   * desk metrics and the audit trail count manual replies only.
   *
   * Like recordFirstResponse, this is independent of any caller transaction:
   * an audit-trail failure must never roll back or block the send itself.
   * Errors are logged and swallowed.
   */
  async recordEmailSentActivity(
    conversationId: string,
    emailId: string,
    emailType: EmailType,
    userId: string,
    sentAt: Date,
  ): Promise<void> {
    try {
      const tickets = await this.prisma.ticket.findMany({
        where: { conversationId },
        select: { id: true, channelId: true, workspaceId: true },
      });
      await this.prisma.ticketActivity.createMany({
        data: tickets.map(ticket => ({
          ticketId: ticket.id,
          updatedBy: userId,
          timestamp: sentAt,
          activityType: ActivityType.EMAIL_SENT,
          channelId: ticket.channelId,
          workspaceId: ticket.workspaceId,
          value: {
            field: 'emailSent',
            emailId,
            emailType,
          } as Prisma.InputJsonValue,
        })),
        skipDuplicates: true,
      });
    } catch (err) {
      logger.error('[EmailService.recordEmailSentActivity] Failed to record email sent activity', {
        conversationId,
        emailId,
        err,
      });
    }
  }

  /**
   * Send a mail-provider (Microsoft/Google) reply on a conversation and
   * persist the Email + ExternalMessage rows. Used by the call-invitation
   * flow; pass `tx` to roll back on provider failures. Zoho replies go
   * through the controller's own path.
   */
  async sendReplyOnConversation(
    params: {
      conversationId: string;
      /**
       * The user this automatic reply is sent for (a call's organiser, an automation's creator,
       * the desk owner): hidden values go out as themselves only for the types that user may see.
       */
      actorUserId: string;
      /** HTML sent; may hold sealed parts (a call invite's title). */
      body: MailText;
      /**
       * What the Email row keeps when `body` is made of parts with sealed ones (a call invite):
       * a text without them (empty when not given). A plain or one sealed body is kept as it is.
       */
      storedBody?: string;
      type: 'REPLY' | 'REPLY_ALL';
      to?: string[];
      cc?: string[];
      bcc?: string[];
      fileAttachments?: OutgoingAttachment[];
    },
    tx?: DbTx,
  ): Promise<{
    emailId: string;
    threadId: string;
    externalMessageId: string;
    externalSourceType: string;
  }> {
    const client = tx ?? this.prisma;

    const conversation = await this.conversationRepository.findById(params.conversationId);
    if (!conversation) throw new Error(`Conversation not found: ${params.conversationId}`);

    // Check if email sending is disabled for this ticket (e.g., during Auto RCA generation)
    const ticket = await client.ticket.findFirst({
      where: { conversationId: params.conversationId },
      select: { id: true, emailReplyEnabled: true },
    });
    if (ticket && ticket.emailReplyEnabled === false) {
      logger.warn(`[emailService.sendReplyOnConversation] Email sending blocked for ticket ${ticket.id} - emailReplyEnabled is false`);
      throw new Error(`Email sending is temporarily disabled for this ticket. An automated process is in progress.`);
    }
    const externalSource = await new ChannelExternalSourceResolver().resolveForChannel(
      conversation.channelId,
    );
    if (!externalSource) throw new Error(`No external source for channel ${conversation.channelId}`);
    const emails = await this.emailRepository.findByConversationId(params.conversationId);
    if (emails.length === 0) throw new Error(`No emails in conversation ${params.conversationId}`);
    const initialEmail = emails[emails.length - 1];
    const latestEmail = emails[0];

    const preference = await this.emailChannelPreferenceRepository.findByChannelId(conversation.channelId);
    if (!preference?.ownerUserId) {
      throw new Error(`Desk owner not configured for channel ${conversation.channelId}. Set ownerUserId in EmailChannelPreference.`);
    }
    const owner = await this.userRepository.findById(preference.ownerUserId);
    if (!owner?.email) {
      throw new Error(`Desk owner user ${preference.ownerUserId} not found or has no email.`);
    }
    const fromEmailAddress = preference.sendAsEmail || owner.email;

    const to = params.to?.length
      ? params.to
      : resolveDefaultReplyRecipients({
          type: params.type,
          initialEmail,
          ownAddresses: [fromEmailAddress, preference.sendAsEmail, owner.email, externalSource.displayName],
        });
    const cc = params.cc ?? (params.type === 'REPLY_ALL' && !params.to ? (initialEmail.cc || []) : []);
    const bcc = params.bcc ?? [];

    const adapter = adapterRegistry.getAdapter(externalSource.name);
    if (!adapter.sendMailReply) {
      throw new Error(`Adapter "${adapter.name}" does not support mail reply`);
    }

    logger.info(
      `[emailService.sendReplyOnConversation] ${params.type} via ${externalSource.sourceType} conv=${params.conversationId}`,
    );
    // A reply to the customer: hidden values that belong to this channel may go out as themselves.
    const sendMailReply = adapter.sendMailReply.bind(adapter);
    const sent = await withCustomerReplyDlp(
      {
        workspaceId: conversation.workspaceId,
        actorUserId: params.actorUserId,
        entityType: ticket ? 'ticket' : 'conversation',
        entityId: ticket?.id ?? params.conversationId,
        destination: 'mail',
        kind: 'MAIL',
        conversationId: params.conversationId,
      },
      () => sendMailReply({
      encryptedCredentials: externalSource.credentials,
      sourceId: externalSource.id,
      body: params.body,
      subject: initialEmail.subject,
      to, cc, bcc,
      initialExternalThreadId: initialEmail.externalThreadId,
      latestExternalThreadId: latestEmail.externalThreadId,
      latestExternalMessageId: latestEmail.externalMessageId,
      fromEmailAddress,
      ...(params.fileAttachments && { fileAttachments: params.fileAttachments }),
      }),
    );

    const externalMessageId = sent.messageId || sent.threadId;
    // `Re: <first mail's subject>`; that subject is sealed, so the stored one is composed.
    const composedSubject = await composeSafe(
      { template: joinTextTemplate, inputs: { parts: ['Re: ', { sealed: initialEmail.subject }] }, current: null },
      { workspaceId: conversation.workspaceId },
    );
    const storedSubject = composedSubject.unchanged ? 'Re: ' : composedSubject.value;
    const email = await client.email.create({
      data: {
        type: params.type === 'REPLY' ? EmailType.REPLY : EmailType.REPLY_ALL,
        subject: storedSubject,
        body: params.body instanceof UnreadableString ? params.body : (plainMailText(params.body) ?? params.storedBody ?? ''),
        to,
        from: fromEmailAddress,
        cc,
        bcc,
        workspaceId: conversation.workspaceId,
        conversationId: params.conversationId,
        channelId: conversation.channelId,
        externalThreadId: sent.threadId,
        externalMessageId,
      } as Prisma.EmailUncheckedCreateInput,
    });
    await syncTicketEmailCount(client, params.conversationId);

    try {
      await client.externalMessage.create({
        data: {
          externalSourceId: externalSource.id,
          externalId: externalMessageId,
          externalThreadId: initialEmail.externalThreadId,
          messageId: email.id,
          entityId: email.id,
          direction: MessageDirection.OUTGOING,
          entityType: ExternalEntityType.EMAIL,
          workspaceId: conversation.workspaceId,
        },
      });
    } catch (err) {
      // P2002 = webhook raced us with the inbound copy of this same message.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    }

    // Record the first response time for SLA tracking. Uses the email's own
    // createdAt so the timestamp is consistent with what is persisted in the DB.
    // Called after the transaction so a tracking failure never rolls back the reply.
    await this.recordFirstResponse(params.conversationId, email.createdAt);

    return {
      emailId: email.id,
      threadId: sent.threadId,
      externalMessageId,
      externalSourceType: externalSource.sourceType,
    };
  }

  async ingestEmailThread(params: IngestEmailThreadParams): Promise<IngestEmailThreadResult> {
    const {
      channelId,
      externalThreadId,
      externalSourceId,
      userId,
      ticketMetadata,
    } = params;

    if (params.emails.length === 0) {
      return { conversationId: '', inserted: 0, duplicates: 0, isNew: false };
    }

    const emails = [...params.emails].sort((a, b) => {
      const at = a.receivedAt?.getTime() ?? 0;
      const bt = b.receivedAt?.getTime() ?? 0;
      return at - bt;
    });

    const firstEmail = emails[0]!;
    const channel = await this.channelRepository.findById(channelId);
    if (!channel) throw new Error(`Channel not found: ${channelId}`);
    if (channel.type !== ChannelType.EMAIL) {
      throw new Error(
        `[EmailService] refusing to ingest into non-EMAIL channel ${channelId} (type=${channel.type})`,
      );
    }

    const existingFirstEmail = await this.emailRepository.findFirstByThreadAndChannel(
      externalThreadId,
      channelId,
    );

    // Cross-mailbox thread lookup via RFC References/In-Reply-To.
    let refsMatchEmail: { conversationId: string; externalThreadId: string } | null = null;
    if (!existingFirstEmail && params.referencedMessageIds?.length) {
      refsMatchEmail = await this.emailRepository.findByRfcMessageIds(
        channelId,
        params.referencedMessageIds,
      );
      if (refsMatchEmail) {
        logger.info('[EmailService] ingestEmailThread: RFC References match found', {
          conversationId: refsMatchEmail.conversationId,
          channelId,
          refsCount: params.referencedMessageIds.length,
        });
      }
    }

    // The same-subject + same-sender merge (auto-merge) is off until it has an indexed sender-address column:
    // a new thread always starts its own conversation here (same thread and RFC References still merge above).
    let preference: Awaited<
      ReturnType<typeof this.emailChannelPreferenceRepository.findByChannelId>
    > = null;
    if (!existingFirstEmail) {
      preference = await this.emailChannelPreferenceRepository.findByChannelId(channelId);
    }

    let boardId: string | undefined;
    let groupId: string | null = null;
    let projectId: string | undefined;
    if (!existingFirstEmail) {
      const externalSource = await this.prisma.externalSource.findUnique({
        where: { id: externalSourceId },
        select: { boardId: true },
      });
      boardId =
        preference?.boardId ?? externalSource?.boardId ?? undefined;
      if (!boardId) {
        const resolved = await resolveChannelDefaultBoard(this.prisma, channelId);
        boardId = resolved?.boardId;
        projectId = resolved?.projectId ?? undefined;
      }
      if (!boardId) {
        throw new Error(
          `[EmailService] No board configured for channel ${channelId}`,
        );
      }
      if (!projectId) {
        const board = await this.boardRepository.findById(boardId);
        projectId = board?.projectId ?? undefined;
      }
      groupId = preference?.assigneeUserGroupId ?? null;
    }

    // Pre-compute SLA due dates before the transaction using the first email's
    // priority (derived from subject) and its receivedAt timestamp.
    // A sealed subject (desk Gmail) is not read: its priority keywords come as a fact.
    const ingestTicketPriority =
      typeof firstEmail.subject === 'string'
        ? derivePriorityFromSubject(firstEmail.subject ?? '')
        : TicketPriority[firstEmail.subjectPriority ?? 'LOW'];
    const ingestSlaResolutionDue = existingFirstEmail
      ? null
      : await this.getSlaResolutionDue(
          boardId,
          ingestTicketPriority,
          firstEmail.receivedAt ?? new Date(),
        );

    const emailRowIds = emails.map(() => uuidv4());
    const emailRows = emails.map((e, i) => ({
      id: emailRowIds[i]!,
      type: e.type ?? EmailType.DEFAULT,
      subject: e.subject,
      body: e.body,
      to: e.to,
      from: e.from,
      cc: e.cc ?? [],
      bcc: e.bcc ?? [],
      replyTo: e.replyTo ?? [],
      channelId,
      externalThreadId,
      externalMessageId: e.externalMessageId,
      rfcMessageId: normalizeRfcMessageId(e.rfcMessageId),
      ...(e.receivedAt && { createdAt: e.receivedAt }),
    }));

    let txResult: ThreadTxResult;
    try {
      // vespaMatchConversationId: null until same-subject auto-merge returns (see ingestEmailThreadTx).
      ({ result: txResult } = await ingestEmailThreadTx(boardId, channelId, userId, channel, firstEmail, projectId, ingestSlaResolutionDue, groupId, ticketMetadata, existingFirstEmail, refsMatchEmail, externalThreadId, null, emailRows, externalSourceId, emails, this));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        logger.warn('[EmailService] ingestEmailThread hit unique conflict, treating as duplicate', {
          channelId,
          externalThreadId,
        });
        return {
          conversationId: existingFirstEmail?.conversationId ?? '',
          inserted: 0,
          duplicates: emails.length,
          isNew: false,
        };
      }
      throw error;
    }

    // Post-commit so refetched label unread counts see the new emails.
    if (txResult.ticketId) {
      websocketService.broadcastLabelUnreadCountsUpdate(channelId);
    }

    const insertedIdSet = new Set(txResult.insertedEmailIds);
    const insertedEmails = emailRows
      .map((row, i) => ({
        id: row.id,
        body: emails[i]!.body,
        meetLinks: emails[i]!.meetLinks,
        externalMessageId: row.externalMessageId,
        uploadedFiles: emails[i]!.uploadedFiles ?? [],
      }))
      .filter(row => insertedIdSet.has(row.id));

    // Initial message + conversation pointer are now seeded inside the
    // transaction above. Only the metadata md sync (which reads committed
    // rows for its query) runs here; if it fails the data is still
    // consistent — only the cached md field is stale, recoverable on next
    // write to the conversation.
    if (txResult.isNew && txResult.ticketId) {
      try {
        await messageMetadataService.syncInitialMessageMd(txResult.conversationId);
      } catch (error) {
        logger.warn('[EmailService] failed to sync initial message md', error);
      }

      void emitDomainEvent(
        {
          type: TICKET_CREATED_EVENT,
          payload: {
            ticketId: txResult.ticketId,
            scope: {
              boardId: boardId ?? null,
              projectId: projectId ?? null,
              channelId: channelId ?? null,
            },
          },
        },
        channel.workspaceId,
      ).catch((err: unknown) => logger.error(`[EmailService] TICKET_CREATED emit failed for ticket ${txResult.ticketId}:`, err));

      if (groupId) {
        const ticketForEmit = { id: txResult.ticketId, workspaceId: channel.workspaceId, channelId, boardId: boardId!, projectId: projectId!, createdBy: userId };
        void emitTicketUpdated({
          ticket: ticketForEmit as Parameters<typeof emitTicketUpdated>[0]['ticket'],
          changes: { userGroupId: { previousValue: null, newValue: groupId } },
          performedById: userId,
        });
      }
    }

    for (const e of insertedEmails) {
      void dispatchEmailEventForEmailId(e.id);
    }

    // Bulk-enqueue tag generation for every inserted email (fire-and-forget — must not block ingestion).
    // Priority 10 (low) so real-time inbound emails (priority 1) always jump ahead in the queue.
    if (config.enableTagGenerationPipeline && insertedEmails.length > 0) {
      void tagGenerationPipeline.addGenerationJobs(
        insertedEmails.map(e => ({
          sourceId: e.id,
          sourceType: DESK_EMAIL_SOURCE_TYPE,
          workspaceId: channel.workspaceId,
          configKey: deskEmailConfigKey(channelId),
        })),
        10,
      ).then((count) => {
        logger.info(`[TagFramework] Enqueued ${count} tag generation jobs for thread in channel ${channelId}`);
      }).catch((err: unknown) => {
        logger.error(`[TagFramework] Failed to enqueue tag generation jobs for channel ${channelId}`, err);
      });
    }

    for (const e of insertedEmails) {
      this.pushVespaJobForMail(e.id, userId, channel.workspaceId).catch(error => {
        logger.error(`[EmailService] Vespa job push failed for mail ${e.id}:`, error);
      });
    }
    if (txResult.isNew && txResult.ticketId) {
      this.pushVespaJobForTicket(txResult.ticketId, userId, channel.workspaceId).catch(error => {
        logger.error(
          `[EmailService] Vespa job push failed for ticket ${txResult.ticketId}:`,
          error,
        );
      });

      // isNew implies !existingFirstEmail, where projectId is resolved — so this is always
      // truthy here; the guard is what narrows string | undefined for TS.
      if (projectId) {
        ticketDuplicateService.persistDuplicateReferences({
          ticketId: txResult.ticketId,
          ticketCreatedBy: userId,
          title: firstEmail.subject,
          description: firstEmail.body,
          projectId,
          userId,
          channelId,
        }).catch((error: unknown) => {
          logger.error('[EmailService] Failed to persist duplicate references for ingested ticket', {
            ticketId: txResult.ticketId,
            error,
          });
        });
      }

      // Enqueue AI classification as a Redis worker job
      await emailClassificationQueue.getQueue().add('classify', {
        ticketId: txResult.ticketId,
        channelId,
        emailId: insertedEmails[0]!.id,
        groupId: groupId ?? null,
      }).catch((err: unknown) => {
        logger.error(`[Classification] Failed to enqueue classification job for ticket ${txResult.ticketId}`, err);
      });
    }

    for (const e of insertedEmails) {
      if (e.uploadedFiles.length > 0) {
        try {
          await this.createEmailAttachments(
            e.id,
            txResult.conversationId,
            channel.id,
            userId,
            channel.workspaceId,
            e.uploadedFiles,
          );
        } catch (error) {
          logger.warn(
            `[EmailService] createEmailAttachments failed for email ${e.id}`,
            error,
          );
        }
      }
    }

    // Process Google Meet links from email bodies and send to SAM
    if (txResult.ticketXyneId && channel.workspaceId) {
      const zohoTicketId = ticketMetadata?.ticketId as string | undefined;
      for (const e of insertedEmails) {
        try {
          const meetResult = await processMeetLinksFromEmail(
            meetLinkText(e.body, e.meetLinks),
            txResult.ticketXyneId,
            channel.workspaceId,
            externalThreadId,
            zohoTicketId
          );
          if (meetResult.processed > 0) {
            logger.info('[EmailService] Processed Google Meet links from ingestEmailThread', {
              xyneTicketId: txResult.ticketXyneId,
              meetCodes: meetResult.meetCodes,
              emailId: e.id,
              hasZohoTicketId: !!zohoTicketId,
            });
          }
        } catch (error) {
          // Don't fail email processing if meet link extraction fails
          logger.error('[EmailService] Failed to process meet links from ingestEmailThread', {
            error: error instanceof Error ? error.message : 'Unknown error',
            emailId: e.id,
            xyneTicketId: txResult.ticketXyneId,
          });
        }
      }
    }

    return {
      conversationId: txResult.conversationId,
      ticketId: txResult.ticketId,
      ticketXyneId: txResult.ticketXyneId,
      inserted: txResult.inserted,
      duplicates: txResult.duplicates,
      isNew: txResult.isNew,
      wasVespaMerge: txResult.wasVespaMerge,
    };
  }
}

// Export singleton instance
export const emailService = new EmailService();
