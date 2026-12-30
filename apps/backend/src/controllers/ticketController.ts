import { Request, Response } from 'express';
import { currentWorkspaceId } from '@/database/tenant/context';
import { ContractError } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { TicketRepository, emitTicketCreated } from '../database/repositories/ticketRepository';
import { ConversationRepository } from '../database/repositories/conversationRepository';
import { BoardRepository } from '../database/repositories/boardRepository';
import { ResourceRepository } from '../database/repositories/resources';
import { ResourceAccessRepository } from '../database/repositories/resourceAccess';
import { ChannelRepository } from '../database/repositories/channelRepository';
import { ChannelParticipantRepository } from '../database/repositories/channelParticipantRepository';
import { MessageRepository } from '../database/repositories/messageRepository';
import { MessageAttachmentRepository } from '../database/repositories/messageAttachmentRepository';
import { EmailRepository } from '../database/repositories/emailRepository';
import { ReleaseRepository } from '../database/repositories/releaseRepository';
import { getGroupedTagsWithConfig, DESK_EMAIL_SOURCE_TYPE, deskEmailConfigKey } from '@/tags';
import {
  CreateTicketRequest,
  GetTicketDetailsResponse,
} from '../types/ticket';
import { syncUserWorkload, syncWorkloadForTicket } from '../utils/workloadUtils';
import { ticketAssignmentService, primaryUserIdOf, secondaryAssignmentsOf } from '../services/ticketAssignmentService';
import { boardUsesRoleSlots, queueTicketAndAssignNow, queueTicketForAutoAssign } from '@/services/assignmentDrainService';
import {
  buildPartialCustomFieldWritePayload,
  syncCustomFieldValues,
  type CustomFieldWritePayload,
} from '../services/ticketCustomFieldService';
import { buildCreationFormFieldChanges, splitTextFields } from '../services/ticketCustomFieldService';
import {
  resolveBoardTicketFormId,
  resolveFormFieldDefinitionsForForm,
  type ResolvedFormFieldDefinition,
} from '@/utils/fieldDefinition';
import type { FormFieldChanges } from '@/automations/triggers/ticket-updated.trigger';
import type { BoardMetadata, FormFieldType } from '@xyne/shared';
import { syncConversationTicketMdFromPrismaTicket } from '../utils/ticketMd';
import { TicketAssignmentsSideEffectHandler } from '@/zero/side-effects/tables/ticket-assignments-handler';
import { TicketsSideEffectHandler } from '@/zero/side-effects/tables/tickets-handler';
import { uploadFiles, UploadedFileResult } from '../services/fileUploadService';
import { superpositionClient } from '@/services/superpositionClient';
import { randomUUID } from 'crypto';
import { createFormEntityValues } from '@/database/repositories/formEntityValueRepository';
import { entityLinkOwnerSchema, type EntityLinkOwner } from '@xyne/shared';
import { vespaQueue } from '@/queues/vespaQueue';
import { ticketSchema, fileSchema, SubApp } from '@/vespa/src/types';
import { isSupportedMimeType } from '@/services/fileProcessor';
import { logger } from '@/utils/logger';
import { resolveChannelDefaultBoard } from '@/utils/channelDefaultBoard';
import { maybeCreateEntryApprovalRequest } from '@/services/stageTransition/stageEntryApproval';
import { db } from '@/database/client';
import { NAMESPACE } from '@/vespa/vespaConfig';
import { DatabaseClient } from '@/database/client';
import { ticketDuplicateService, type DuplicateScopeFieldValue } from '@/services/ticketDuplicateService';
import { BaseTicketType,
  FormContextType,
  FormEntityType,
  parseFieldOptionValues,
  resolveParentOption,
  ReleaseTrackingMode,
  TicketStatusV2,
  TicketPriority,
  AttachmentEntityType,
  ChannelType,
  TicketReferenceRelation,
  BoardType,
  WorkspaceRole,
  OrgRole,
  AccessType,
  MessageType,
} from '@xyne/shared';
import { isReleaseTicket } from '@xyne/shared';
import { AppError } from '@/middleware/errorHandler';

import { userActivityTrackingService } from '@/services/userActivityTrackingService';
import { ticketService } from '@/services/ticketService';
import { emailService } from '@/services/emailService';
import { dualWriteTicketTags } from '@/services/ticketTagDualWriteService';
import { createTicketWithConversationTx } from '@/bypassAcl/transactions/controllersTicketController';
import { createTicketTx, TicketCreateAccessError } from '@/bypassAcl/transactions/controllersTicketController';
import type { DbTicket } from '@/database/db';
import { mergeTicketTx } from '@/bypassAcl/transactions/controllersTicketController';
import { unmergeTicketTx } from '@/bypassAcl/transactions/controllersTicketController';


export const prisma = DatabaseClient.getInstance();

type MyTicketBoardOption = {
  id: string;
  name: string;
  projectId?: string;
};

const MAX_DUPLICATE_DECISIONS = 20;

const duplicateDecisionsOf = (raw: unknown): { sameAs: string | null; notSame: string[] } => {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { sameAs: null, notSame: [] };
    }
  }
  if (!value || typeof value !== 'object') return { sameAs: null, notSame: [] };
  const { sameAs, notSame } = value as { sameAs?: unknown; notSame?: unknown };
  return {
    sameAs: typeof sameAs === 'string' && sameAs.length > 0 ? sameAs : null,
    notSame: (Array.isArray(notSame) ? notSame : [])
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .slice(0, MAX_DUPLICATE_DECISIONS),
  };
};

export class TicketController {
  ticketRepository: TicketRepository;
  conversationRepository: ConversationRepository;
  private boardRepository: BoardRepository;
  channelRepository: ChannelRepository;
  private channelParticipantRepository: ChannelParticipantRepository;
  messageRepository: MessageRepository;
  messageAttachmentRepository: MessageAttachmentRepository;

  constructor() {
    this.ticketRepository = new TicketRepository();
    this.conversationRepository = new ConversationRepository();
    this.boardRepository = new BoardRepository();
    this.channelRepository = new ChannelRepository();
    this.channelParticipantRepository = new ChannelParticipantRepository();
    this.messageRepository = new MessageRepository();
    this.messageAttachmentRepository = new MessageAttachmentRepository();
  }

  async pushVespaJobForAttachments(
    attachments: Array<{ id: string; mimetype: string }>,
    userId: string,
    workspaceId?: string
  ): Promise<void> {
    if (attachments.length === 0) return;

    // Filter only supported MIME types (PDF, DOCX, TXT, MD, etc.)
    const supportedAttachments = attachments.filter(att => isSupportedMimeType(att.mimetype));

    for (const attachment of supportedAttachments) {
      vespaQueue.addJob({
        schema: fileSchema,
        jobType: "feed",
        docId: attachment.id,
        app: SubApp.TICKET_ATTACHMENT,
        ...(workspaceId ? { workspaceId } : {}),
      }).catch(async (error) => {
        logger.error(`[TicketController] Error queuing Vespa job for attachment ${attachment.id}:`, error);
        // Log failed insertion to Postgres
        try {
          const logWorkspaceId = workspaceId ?? currentWorkspaceId();
          if (!logWorkspaceId) throw new Error('workspaceId required: no tenant context');
          if (db.vespaInsertionLogs) {
            await db.vespaInsertionLogs.create({
              data: {
                status: "FAILED",
                type: "INSERT",
                entityId: attachment.id,
                entityType: fileSchema,
                namespace: NAMESPACE,
                errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
                errorDetails: JSON.stringify(error),
                userId: userId,
                workspaceId: logWorkspaceId,
                createdAt: new Date(),
              },
            });
          }
        } catch (dbError) {
          logger.error('Failed to log Vespa insertion error to database:', dbError);
        }
      });
    }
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
      userId,
      ...(workspaceId ? { workspaceId } : {}),
    }).catch(async (error) => {
      logger.error(`[TicketController] Error queuing Vespa job for ticket ${ticketId}:`, error);
      try {
        const logWorkspaceId = workspaceId ?? currentWorkspaceId();
        if (!logWorkspaceId) throw new Error('workspaceId required: no tenant context');
        const vespaLogs = db.vespaInsertionLogs;
        if (vespaLogs) {
          await vespaLogs.create({
            data: {
              status: "FAILED",
              type: "INSERT",
              entityId: ticketId,
              entityType: ticketSchema,
              namespace: NAMESPACE,
              errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
              errorDetails: JSON.stringify(error),
              userId,
              workspaceId: logWorkspaceId,
              createdAt: new Date(),
            },
          });
        }
      } catch (dbError) {
        logger.error('Failed to log Vespa insertion error to database:', dbError);
      }
    });
  }

  /**
   * Shared method to create a ticket with conversation context
   * Used by both HTTP API and transcription agent tool
   */
  async createTicketWithConversation(params: {
    title: string;
    description: string;
    createdBy: string;
    updatedBy: string;
    conversationId: string;
    projectId: string;
    boardId: string;
    assignedTo?: string;
    priority?: string;
    statusV2?: string;
    metadata?: Record<string, any>;
    messageContent?: string;
    messageSubtype?: string;
    entityLinkContext?: EntityLinkOwner;
  }): Promise<DbTicket> {
    const {
      title,
      description,
      createdBy,
      updatedBy,
      conversationId,
      projectId,
      boardId,
      assignedTo,
      priority = 'MEDIUM',
      statusV2 = 'TODO',
      metadata = {},
      messageContent,
      messageSubtype = 'ai_ticket',
      entityLinkContext,
    } = params;

    const ticket = await createTicketWithConversationTx(this, conversationId, projectId, title, description, createdBy, updatedBy, assignedTo, boardId, statusV2, priority, messageContent, messageSubtype, metadata, entityLinkContext);

    // Ticket committed on its initial stage — auto-create the on-entry approval
    // request if that stage's single outgoing transition is configured for it.
    // Post-commit + fire-and-forget so it can't delay or fail ticket creation.
    if (ticket.stageName) {
      void maybeCreateEntryApprovalRequest(ticket.id, createdBy, ticket.stageName);
    }

    // Automations re-read the ticket on their own connection, so the event must
    // not be published before the transaction above commits.
    void emitTicketCreated(ticket, undefined, createdBy);

    ticketDuplicateService.persistDuplicateReferences({
      ticketId: ticket.id,
      ticketCreatedBy: ticket.createdBy,
      title,
      description,
      projectId,
      userId: createdBy,
      channelId: ticket.channelId,
    }).catch((error: Error) => {
      logger.error('Failed to persist duplicate references for ticket', {
        ticketId: ticket.id,
        error,
      });
    });

    return ticket;
  }

  /**
   * Boards holding non-support tickets the caller created or is assigned, newest first
   * (GET /tickets/my-board-ids, and the typed GET /tickets/claw/my-board-ids). Refusals are
   * thrown ContractErrors.
   */
  async myTicketBoardIds(user: AuthenticatedUser | undefined): Promise<{ boardIds: string[]; boards: MyTicketBoardOption[] }> {
    try {
      const userId = user?.id;
      const workspaceId = user?.workspaceId;
      if (!userId || !workspaceId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const boardRows = await prisma.ticket.findMany({
        where: {
          workspaceId,
          isArchived: false,
          AND: [
            {
              OR: [
                { assignedTo: { in: [`user:${userId}`, userId] } },
                { createdBy: { in: [`user:${userId}`, userId] } },
              ],
            },
            {
              OR: [
                { ticketType: null },
                { ticketType: { not: BaseTicketType.Support } },
              ],
            },
          ],
        },
        select: {
          boardId: true,
          createdAt: true,
        },
        orderBy: {
          createdAt: 'desc',
        },
        distinct: ['boardId'],
      });
      const boardIds = boardRows
      .map(row => row.boardId)
      .filter((boardId): boardId is string => Boolean(boardId));

    const boards = await prisma.board.findMany({
      where: {
        id: { in: boardIds },
        workspaceId,
      },
      select: {
        id: true,
        name: true,
        projectId: true,
      },
    });

    const boardById = new Map(boards.map(board => [board.id, board]));
    const boardDetails: MyTicketBoardOption[] = boardIds.map(boardId => {
      const board = boardById.get(boardId);
      return {
        id: boardId,
        name: board?.name ?? boardId,
        ...(board?.projectId ? { projectId: board.projectId } : {}),
      };
    });

      return {
        boardIds,
        boards: boardDetails,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[TicketController] Failed to fetch my ticket board ids', error);
      throw new ContractError(500, { error: 'Failed to fetch board ids' });
    }
  }

  /**
   * A board's ticket form fields (GET /tickets/board-fields, and the typed
   * GET /tickets/claw/board-fields). Refusals are thrown ContractErrors.
   */
  async boardTicketFields(user: AuthenticatedUser | undefined, rawBoardId: string) {
    try {
      const boardId = rawBoardId.trim();
      if (!boardId) throw new ContractError(400, { error: 'boardId is required' });
      if (!user?.id) throw new ContractError(401, { error: 'User not authenticated' });

      // Workspace-scoped by the tenant ACL extension, so a board in another
      // workspace reads as missing rather than leaking its form.
      const board = await db.board.findUnique({
        where: { id: boardId },
        select: { id: true, name: true },
      });
      if (!board) throw new ContractError(404, { error: 'Board not found' });

      const formId = await resolveBoardTicketFormId(db, boardId);
      if (!formId) return { boardId, boardName: board.name, formId: null, fields: [] };

      const definitions = await resolveFormFieldDefinitionsForForm(db, formId);
      const fields = definitions.map(field => {
        const parent = field.parentOptionId
          ? resolveParentOption(definitions, field.parentOptionId)
          : undefined;
        return {
          fieldName: field.fieldName,
          fieldType: field.fieldType,
          required: !field.isOptional,
          options: parseFieldOptionValues(field.fieldEnum),
          ...(parent
            ? { shownWhen: { fieldName: parent.parentField.fieldName, equals: parent.option.value } }
            : {}),
        };
      });

      return { boardId, boardName: board.name, formId, fields };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[TicketController] Failed to fetch board ticket fields', {
        boardId: rawBoardId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new ContractError(500, { error: 'Failed to fetch board ticket fields' });
    }
  }

  /** POST /api/tickets for the SDK dispatcher (api/sdk/direct.ts): createTicketOutcome, answered on Express. */
  createTicket = async (req: Request, res: Response): Promise<void> => {
    const reqFiles = (req as Express.Request & { files?: { [fieldname: string]: Express.Multer.File[] } }).files || {};
    const outcome = await this.createTicketOutcome({
      user: req.user,
      body: req.body ?? {},
      files: reqFiles['files'] || [],
      supportTicket: req.headers['x-support-ticket'] === 'true',
    });
    res.status(outcome.status).json(outcome.body);
  };

  /**
   * Creates a ticket: POST /api/tickets (typed; also the SDK dispatcher's Express createTicket) and
   * Claw's POST /api/tickets/claw. `body` is the request body with `description` in its stored form
   * (workspace-DEK ciphertext from an encrypted route, else plaintext); `files` are the uploaded
   * `files` parts; `supportTicket` is the `x-support-ticket: true` header (an error report, whose
   * channel and board come from config). The answer is returned, never written.
   */
  async createTicketOutcome(input: {
    user: AuthenticatedUser | undefined;
    body: Record<string, any>;
    files: Express.Multer.File[];
    supportTicket: boolean;
  }): Promise<{ status: number; body: unknown }> {
    const body: Record<string, any> = { ...input.body };
    try {
      // Set only from server config below; the x-support-ticket header alone never trusts a channel.
      let supportChannelId: string | undefined;
      // If this is a support/error-report ticket, resolve channel+board from CAC
      if (input.supportTicket) {
        const cacConfig = await superpositionClient.getObjectValue(
          'error_report_channel_config',
          null,
          {},
        ) as { channelId: string; boardId?: string } | null;

        if (!cacConfig?.channelId) {
          return { status: 503, body: { error: 'Error reporting is not configured.' } };
        }

        const channel = await this.channelRepository.findById(cacConfig.channelId);
        if (!channel) {
          return { status: 503, body: { error: 'Support channel not found.' } };
        }

        const SUPPORT_TAG = 'Support Ticket';
        const existingTags: string[] = Array.isArray(body.tags) ? body.tags : [];
        body.channelId = cacConfig.channelId;
        supportChannelId = cacConfig.channelId;
        if (cacConfig.boardId) {
          body.boardId = cacConfig.boardId;
          const board = await this.boardRepository.findBoardById(cacConfig.boardId);
          if (!board?.projectId) {
            return { status: 503, body: { error: 'Support board has no project mapping.' } };
          }
          body.projectId = board.projectId;
        } else {
          // No explicit board configured — resolve the channel's default board
          // (ChannelBoardMapping first, legacy channel.projectId as fallback) and
          // derive projectId from that board, never from channel.projectId directly.
          const resolved = await resolveChannelDefaultBoard(db, channel.id);
          if (!resolved?.projectId) {
            return { status: 503, body: { error: 'Support channel not found or has no project mapping.' } };
          }
          body.projectId = resolved.projectId;
        }
        body.tags = [
          SUPPORT_TAG,
          ...existingTags.filter(t => t.toLowerCase() !== SUPPORT_TAG.toLowerCase()),
        ];
      }

      // Handle both FormData (with files) and JSON requests
      const {
        id: requestedTicketId,
        title,
        description,
        assignedTo,
        projectId: clientProjectId,
        userGroupId,
        statusV2,
        priority,
        eta,
        metadata: requestedMetadata,
        closedAt,
        closedBy,
        sourceConversationId,
        sourceMessageId: requestedSourceMessageId,
        channelId: requestedChannelId,
        excludedChatAttachmentIds: rawExcludedChatAttachmentIds,
        draftAttachmentIds,
        tags,
        parentTicketId,
        ticketType,
        stageName
      }: Partial<CreateTicketRequest> & { parentTicketId?: string } = body;

      // `flow` and `etaManagement` are written by the server only.
      const metadata =
        requestedMetadata && typeof requestedMetadata === 'object' && !Array.isArray(requestedMetadata)
          ? { ...requestedMetadata, flow: undefined, etaManagement: undefined }
          : requestedMetadata;

      let projectId = clientProjectId;
      // Replaced by the source conversation's channel and first message when sourceConversationId is given.
      let channelId = requestedChannelId;
      let sourceMessageId = requestedSourceMessageId;

      const fromTicketsTab = body.fromTicketsTab === true || body.fromTicketsTab === 'true';

      // Multipart sends a single id as a string; normalise it to a list.
      const excludedChatAttachmentIds =
        typeof rawExcludedChatAttachmentIds === 'string' ? [rawExcludedChatAttachmentIds] : rawExcludedChatAttachmentIds;
      if (
        excludedChatAttachmentIds !== undefined &&
        (!Array.isArray(excludedChatAttachmentIds) || !excludedChatAttachmentIds.every(id => typeof id === 'string'))
      ) {
        return { status: 400, body: { error: 'Invalid format for excludedChatAttachmentIds. Must be an array of strings.' } };
      }

      // Validate draftAttachmentIds if provided
      if (draftAttachmentIds && !Array.isArray(draftAttachmentIds)) {
        return { status: 400, body: { error: 'Invalid format for draftAttachmentIds. Must be an array of strings.' } };
      }

      // Extract files from multer if present
      // uploadMultiple uses fields() so files are stored as { files: [...], thumbnails: [...] }
      const files = input.files;

      // Parse file metadata if present (contains dimensions for images/videos)
      let fileMetadata: Array<{ fileIndex: number; hasThumbnail: boolean; thumbnailIndex?: number; width?: number; height?: number }> | undefined;
      if (body.fileMetadata) {
        try {
          fileMetadata = JSON.parse(body.fileMetadata);
        } catch {
          logger.warn('[Ticket Creation] Failed to parse fileMetadata');
        }
      }

      // Extract the entity-link owner stamp if present (multipart sends a JSON string).
      let entityLinkOwner: EntityLinkOwner | undefined;
      if (body.entityLinkContext) {
        try {
          const rawStamp =
            typeof body.entityLinkContext === 'string'
              ? JSON.parse(body.entityLinkContext)
              : body.entityLinkContext;
          entityLinkOwner = entityLinkOwnerSchema.parse(rawStamp);
        } catch {
          return { status: 400, body: { error: 'Invalid entityLinkContext' } };
        }
      }

      // Extract dynamic fields — multipart sends a JSON string, JSON sends an object.
      let dynamicFields: Record<string, string | string[]> = {};
      if (typeof body.dynamicFields === 'string') {
        try {
          dynamicFields =
            (JSON.parse(body.dynamicFields) as Record<string, string | string[]>) || {};
        } catch {
          return { status: 400, body: { error: 'dynamicFields is not valid JSON' } };
        }
      } else if (body.dynamicFields && typeof body.dynamicFields === 'object') {
        dynamicFields = body.dynamicFields as Record<string, string | string[]>;
      }
      if (!title) return { status: 400, body: { error: 'Title is required' } };
      if (!description) return { status: 400, body: { error: 'Description is required' } };
      if (!projectId) return { status: 400, body: { error: 'ProjectId is required' } };

      // Creating a ticket from a message: only the caller's own first message of a conversation.
      // The channel and source message come from the stored conversation, never the request alone.
      let source: { conversationId: string; initialMessageId: string; excludedChatAttachmentIds: string[] } | undefined;
      if (sourceConversationId) {
        if (!input.user) {
          return { status: 401, body: { error: 'Authentication required' } };
        }
        const sourceConversation = await this.conversationRepository.findById(sourceConversationId);
        const sourceFirstMessage = sourceConversation?.initialMessageId
          ? await this.messageRepository.findById(sourceConversation.initialMessageId)
          : null;
        if (
          !sourceConversation ||
          !sourceConversation.initialMessageId ||
          !sourceFirstMessage ||
          sourceFirstMessage.workspaceId !== input.user.workspaceId
        ) {
          return { status: 400, body: { error: 'Source conversation not found' } };
        }
        if (sourceFirstMessage.senderId !== input.user.id) {
          return { status: 403, body: {
            error: 'You can only create a ticket from your own message',
            code: 'NOT_MESSAGE_SENDER',
          } };
        }
        if (sourceFirstMessage.isDeleted || sourceFirstMessage.msgType === MessageType.SYSTEM) {
          return { status: 400, body: { error: 'This message cannot be used to create a ticket' } };
        }
        if (sourceConversation.ticketId) {
          return { status: 409, body: { error: 'A ticket was already created from this conversation' } };
        }
        if (channelId && channelId !== sourceConversation.channelId) {
          return { status: 400, body: {
            error: 'channelId does not match the channel of sourceConversationId',
            code: 'CHANNEL_CONVERSATION_MISMATCH',
          } };
        }
        if (sourceMessageId && sourceMessageId !== sourceConversation.initialMessageId) {
          return { status: 400, body: { error: 'sourceMessageId is not the first message of sourceConversationId' } };
        }
        channelId = sourceConversation.channelId;
        sourceMessageId = sourceConversation.initialMessageId;
        source = {
          conversationId: sourceConversation.conversationId,
          initialMessageId: sourceConversation.initialMessageId,
          excludedChatAttachmentIds: excludedChatAttachmentIds ?? [],
        };
      }

      if (!channelId) {
        return { status: 400, body: { error: 'channelId is required' } };
      }

      // Validate multi-repo release config before the ticket exists (and the 201
      // is sent) — an incomplete repo would otherwise be silently dropped when
      // persisting releaseRepos, quietly covering fewer repos than configured.
      const rawReleaseRepos = dynamicFields?.['releaseRepos'];
      let releaseRepoBoardIds: string[] = [];
      if (rawReleaseRepos !== undefined) {
        if (!input.user) {
          return { status: 401, body: { error: 'Authentication required' } };
        }
        const privileged =
          input.user.role === WorkspaceRole.ADMIN ||
          input.user.role === WorkspaceRole.OWNER ||
          input.user.orgRole === OrgRole.ADMIN ||
          input.user.orgRole === OrgRole.OWNER;
        if (!privileged) {
          const releaseResource = await new ResourceRepository().findByName('RELEASE-MANAGER');
          const allowed = releaseResource
            ? await new ResourceAccessRepository().hasAccess(input.user.id, releaseResource.id, AccessType.WRITE)
            : false;
          if (!allowed) {
            return { status: 403, body: { error: 'Release Manager write access is required to create a release.' } };
          }
        }
        let parsedReleaseRepos: unknown;
        try {
          parsedReleaseRepos =
            typeof rawReleaseRepos === 'string' ? JSON.parse(rawReleaseRepos) : rawReleaseRepos;
        } catch {
          return { status: 400, body: { error: 'releaseRepos is not valid JSON' } };
        }
        if (Array.isArray(parsedReleaseRepos)) {
          const incomplete = parsedReleaseRepos.filter((r: any) => {
            const has = (key: string): boolean => Boolean(String(r?.[key] ?? '').trim());
            return !(has('mainReleaseBoardId') && has('branch') && has('deployedCommit') && has('newCommit'));
          });
          if (incomplete.length > 0) {
            return { status: 400, body: {
              error: `Each release repo needs mainReleaseBoardId, branch, deployedCommit and newCommit; ${incomplete.length} repo(s) are incomplete.`,
            } };
          }
          const isSha = (s: string): boolean => /^[0-9a-f]{7,40}$/i.test(s);
          const invalid = parsedReleaseRepos.filter((r: any) => {
            const deployed = String(r?.deployedCommit ?? '').trim();
            const newCommit = String(r?.newCommit ?? '').trim();
            return !isSha(deployed) || !isSha(newCommit) || deployed === newCommit;
          });
          if (invalid.length > 0) {
            return { status: 400, body: {
              error: `Each release repo needs a distinct valid deployed and new commit hash; ${invalid.length} repo(s) are invalid.`,
            } };
          }
          const actorWorkspaceId = input.user.workspaceId;
          const boardIds = [
            ...new Set(
              parsedReleaseRepos.map((r: any) => String(r?.mainReleaseBoardId ?? '').trim()).filter(Boolean),
            ),
          ];
          const repoBoards = await db.board.findMany({
            where: { id: { in: boardIds } },
            select: { id: true, workspaceId: true, projectId: true, boardType: true },
          });
          const owned =
            repoBoards.length === boardIds.length &&
            repoBoards.every(
              b => b.workspaceId === actorWorkspaceId && b.boardType === BoardType.RELEASE,
            ) &&
            new Set(repoBoards.map(b => b.projectId)).size <= 1;
          if (!owned) {
            return { status: 403, body: {
              error: 'Release repositories must be release boards in your workspace and belong to one project.',
            } };
          }
          releaseRepoBoardIds = boardIds;
        }
      }

      // Validate boardId based on channel type
      let boardId = body.boardId as string | undefined;
      if (!boardId) {
        let isSupportChannel = false;
        if (channelId) {
          const channel = await this.channelRepository.findById(channelId);
          isSupportChannel = channel?.type === ChannelType.SUPPORT;
        }

        if (isSupportChannel) {
          // Support channels can use default board
          boardId = await this.boardRepository.findDefaultBoardIdForProject(projectId);
        } else {
          // Non-support channels must provide boardId
          return { status: 400, body: { error: 'boardId is required' } };
        }
      }

      // A release config's main board takes tickets only from its release channel. Keyed
      // on the board, not the requested ticket type, which the client could leave out.
      {
        const releaseBoardIds = [
          ...new Set([boardId, ...releaseRepoBoardIds].filter((id): id is string => !!id)),
        ];
        const otherChannelConfig = await db.application.findFirst({
          where: {
            mainReleaseBoardId: { in: releaseBoardIds },
            NOT: { channelId: channelId ?? '' },
          },
          select: { id: true },
        });
        if (otherChannelConfig) {
          return { status: 403, body: {
            error: "This release board belongs to another release config; create the release from that config's release channel.",
          } };
        }
      }

      // Validate enum fields if provided
      if (statusV2 && !Object.values(TicketStatusV2).includes(statusV2 as TicketStatusV2)) {
        return { status: 400, body: {
          error: `Invalid statusV2 provided. Must be one of: ${Object.values(TicketStatusV2).join(', ')}`
        } };
      }

      if (priority && !Object.values(TicketPriority).includes(priority as TicketPriority)) {
        return { status: 400, body: {
          error: `Invalid priority provided. Must be one of: ${Object.values(TicketPriority).join(', ')}`
        } };
      }

      const userId = input.user?.id;
      if (!userId || !input.user) {
        return { status: 401, body: { error: 'User not authenticated' } };
      }

      if (body.createdBy && body.createdBy !== userId) {
        return { status: 400, body: { error: 'createdBy must match the authenticated user' } };
      }
      if (body.updatedBy && body.updatedBy !== userId) {
        return { status: 400, body: { error: 'updatedBy must match the authenticated user' } };
      }
      if (body.closedBy && body.closedBy !== userId) {
        return { status: 400, body: { error: 'closedBy must match the authenticated user' } };
      }

      const queryContext = {
        userID: userId,
        workspaceId: input.user.workspaceId,
        role: input.user.role,
        orgRole: input.user.orgRole,
        memberId: input.user.memberId,
      };

      const initialMessageId = randomUUID();

      const board = await this.boardRepository.findBoardById(boardId);
      if (board?.projectId) {
        projectId = board.projectId;
      }
      const effectiveStatusV2 =
        board?.boardType === BoardType.FLOW ? TicketStatusV2.TODO : (statusV2 as TicketStatusV2);
      const effectiveStageName = board?.boardType === BoardType.FLOW ? 'TODO' : stageName;
      const effectiveTicketType =
        board?.boardType === BoardType.FLOW && !parentTicketId
          ? BaseTicketType.Epic
          : ticketType;

      // Process file uploads BEFORE transaction (external I/O operation)
      let uploadedFiles: UploadedFileResult[] = [];
      if (files.length > 0 && (!draftAttachmentIds || draftAttachmentIds.length === 0)) {
        // Fail entire ticket creation if file upload fails
        // Pass fileMetadata to include dimensions for images/videos
        uploadedFiles = await uploadFiles(files, undefined, fileMetadata);
      }

      if (sourceMessageId) {
        const sourceMessage = await this.messageRepository.findById(sourceMessageId);
        if (!sourceMessage || sourceMessage.workspaceId !== input.user.workspaceId) {
          return { status: 400, body: { error: 'Source message not found' } };
        }
        const existingFromMessage = await prisma.ticket.findUnique({
          where: { messageId: sourceMessageId },
          select: { xyneId: true },
        });
        if (existingFromMessage) {
          return { status: 409, body: {
            error: `A ticket (${existingFromMessage.xyneId}) was already created from this message`,
          } };
        }
      }

      // Auto-assign ticket if userGroupId is provided but assignedTo is not
      let pendingFullRoleAssignment = false;

      if (userGroupId && !assignedTo) {
        try {
          const boardMetaRow = await prisma.board.findUnique({ where: { id: boardId }, select: { metadata: true } });
          const boardMeta = boardMetaRow?.metadata as BoardMetadata | undefined;

          if (
            (Array.isArray(boardMeta?.assignmentRoles) && boardMeta!.assignmentRoles!.length > 0)
            || boardMeta?.fullRoleAssignment === true
          ) {
            // Full role assignment will be done after ticket creation
            pendingFullRoleAssignment = true;
          }
        } catch (error) {
          logger.error('[Ticket Creation] Error during auto-assignment:', error);
          // Continue with ticket creation even if assignment fails
        }
      }

      let formMapping: Awaited<ReturnType<typeof prisma.formContextMapping.findFirst>> | null = null;
      let formFields: ResolvedFormFieldDefinition[] = [];
      if (body.textFields || Object.keys(dynamicFields as Record<string, string>).length > 0) {
        try {
          formMapping = await prisma.formContextMapping.findFirst({
            where: { contextId: boardId, contextType: FormContextType.BOARD, entityType: FormEntityType.TICKET },
          });
          if (formMapping) {
            formFields = await resolveFormFieldDefinitionsForForm(prisma, formMapping.formId);
          }
        } catch (err) {
          logger.error('[Ticket Creation] Error resolving form mapping/fields:', err);
        }
      }

      let formFieldChangesForEmit: FormFieldChanges | undefined;
      let duplicateScopeValues: DuplicateScopeFieldValue[] | undefined;
      let fieldsWithValues: {
        fieldId: string;
        fieldName: string;
        fieldType: FormFieldType;
        value: unknown;
        textHash?: string;
      }[] = [];
      if (formFields.length > 0) {
        const texts = body.textFields
          ? await splitTextFields(body.textFields, formFields, input.user.workspaceId)
          : undefined;
        fieldsWithValues = formFields.flatMap(({ id, fieldName, fieldType }) => {
          const written = texts?.get(fieldName) ?? { value: dynamicFields[fieldName] };
          return written.value === undefined ? [] : [{ fieldId: id, fieldName, fieldType, ...written }];
        });
        if (fieldsWithValues.length > 0) {
          formFieldChangesForEmit = buildCreationFormFieldChanges(fieldsWithValues);
          duplicateScopeValues = fieldsWithValues.map(({ fieldId, value, textHash }) => ({ fieldId, value, textHash }));
        }
      }

      // Wrap all database operations in a transaction for data integrity
      let ticket: Awaited<ReturnType<typeof createTicketTx>>['ticket'];
      try {
        ({ ticket } = await createTicketTx(projectId, this, requestedTicketId, title, description, userId, assignedTo, userGroupId, boardId, effectiveStatusV2, priority, eta, metadata, closedAt, closedBy, sourceMessageId, effectiveTicketType, effectiveStageName, dynamicFields, formFieldChangesForEmit, channelId, entityLinkOwner, fromTicketsTab, initialMessageId, board, uploadedFiles, draftAttachmentIds, {
          workspaceId: input.user.workspaceId,
          channelId,
          boardId,
          isGuest: input.user.role === 'GUEST',
          trustedChannelId: supportChannelId,
        }, source));
      } catch (error) {
        if (error instanceof TicketCreateAccessError) {
          return { status: 403, body: { error: error.message, code: error.code } };
        }
        throw error;
      }

      // Ticket committed on its initial stage — auto-create the on-entry approval
      // request if that stage's single outgoing transition is configured for it.
      // Post-commit + fire-and-forget so it can't delay or fail ticket creation.
      if (ticket.stageName) {
        void maybeCreateEntryApprovalRequest(ticket.id, ticket.createdBy, ticket.stageName);
      }

      // Automations re-read the ticket on their own connection, so the event must
      // not be published before the transaction above commits.
      void emitTicketCreated(ticket, formFieldChangesForEmit, ticket.createdBy);

      const ticketChannelId = channelId;
      if (ticketChannelId) {
        try {
          await this.channelRepository.updateLastActivity(ticketChannelId);
        } catch (err) {
          logger.warn(
            `[createTicket] Skipped last-activity update for channel ${String(ticketChannelId).replace(/[\r\n]/g, '')}: ${(err instanceof Error ? err.message : String(err)).replace(/[\r\n]/g, '')}`,
          );
        }

        // A ticket raised on an email desk from somewhere other than the
        // mailbox — WhatsApp, a chat message, the ticket form — has nobody
        // written to yet, so the agent who opens it finds an empty composer.
        // Draft that first email now, exactly as an inbound email would have.
        // No-ops unless the channel has auto-draft switched on; fire-and-forget,
        // because a draft is a convenience and must never fail or delay the
        // ticket.
        // A description from an encrypted call is sealed (an UnreadableString, opened only at the
        // boundaries): the draft goes without it then.
        void emailService
          .triggerOpeningAutoDraft({
            ticketId: ticket.id,
            conversationId: ticket.conversationId,
            channelId: ticketChannelId,
            title: ticket.title,
            description: typeof description === 'string' ? description : '',
          })
          .catch(err =>
            logger.warn('[createTicket] opening auto-draft failed', {
              ticketId: ticket.id,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
      }

      // Create TicketTag records for each tag
      if (tags && tags.length > 0) {
        try {
          await prisma.ticketTag.createMany({
            data: tags.map(tagName => ({
              name: tagName.trim(),
              ticketId: ticket.id,
              workspaceId: ticket.workspaceId,
            })),
          });
          await dualWriteTicketTags(ticket.id, tags.map(t => t.trim()), prisma);
          logger.info(`[Ticket Creation] Created ${tags.length} tags for ticket ${ticket.id}`);
        } catch (error) {
          logger.error('[Ticket Creation] Error creating ticket tags:', error);
          // Don't fail ticket creation if tag creation fails
        }
      }


      // Create FormEntityValues records for dynamic fields
      if (formMapping && fieldsWithValues.length > 0) {
        const { formId } = formMapping;
        try {
          // Create FormEntityValues for each dynamic field
          const formEntityValuesData = fieldsWithValues.map(({ fieldId, fieldType, value, textHash }) => ({
            fieldType,
            value,
            textHash,
            formId,
            entityId: ticket.id,
            entityType: FormEntityType.TICKET,
            fieldId,
            contextId: boardId,
            workspaceId: ticket.workspaceId,
          }));
          await createFormEntityValues(prisma, formEntityValuesData);
          logger.info(`[Ticket Creation] Created ${formEntityValuesData.length} form entity values for ticket ${ticket.id}`);
        } catch (error) {
          logger.error('[Ticket Creation] Error creating form entity values:', error);
          // Don't fail ticket creation if form entity values creation fails
        }
      }

      // Queue Vespa job after the ticket and any form fields are fully ingested.
      await this.pushVespaJobForTicket(ticket.id, userId, input.user?.workspaceId);

      void userActivityTrackingService.trackTicketCreated(userId, {
        ticketId: ticket.id,
        boardId: ticket.boardId,
      });

      // Full role assignment when toggle is ON (runs after ticket is committed)
      let fraAssignedUserId: string | null = null;
      if (pendingFullRoleAssignment && userGroupId) {
        try {
          const fullRoles = await ticketAssignmentService.assignFullRolesToTicket({
            ticketId: ticket.id,
            userGroupId,
            boardId,
            createdBy: userId,
            projectId: ticket.projectId,
            channelId: ticket.channelId,
          });
          const primaryUserId = primaryUserIdOf(fullRoles);
          if (primaryUserId) {
            const prevAssignedTo = ticket.assignedTo;
            const updatedTicket = await prisma.ticket.update({
              where: { id: ticket.id },
              data: { assignedTo: primaryUserId },
            });
            await syncConversationTicketMdFromPrismaTicket(prisma, updatedTicket);
            fraAssignedUserId = primaryUserId;

            const ticketsHandler = new TicketsSideEffectHandler(queryContext);
            ticketsHandler.onUpdate({
              entityId: ticket.id,
              entityType: 'tickets',
              operation: 'update',
              args: { assignedTo: primaryUserId },
              previousValue: {
                assignedTo: prevAssignedTo,
                stageName: ticket.stageName,
                statusV2: ticket.statusV2,
                eta: ticket.eta ? ticket.eta.getTime() : null,
                boardId: ticket.boardId,
                createdBy: ticket.createdBy,
                channelId: ticket.channelId,
              },
            }).catch(err => logger.error('[Ticket Creation] TicketsSideEffectHandler error:', err));
          }

          const assignmentsHandler = new TicketAssignmentsSideEffectHandler(queryContext);
          const fraAssignments = secondaryAssignmentsOf(fullRoles);
          for (const assignment of fraAssignments) {
            assignmentsHandler.onInsert({
              entityId: assignment.assignmentId,
              entityType: 'ticket_assignments',
              operation: 'insert',
            }).catch(err => logger.error(`[Ticket Creation] TicketAssignmentsSideEffectHandler error for assignment ${assignment.assignmentId}:`, err));
          }

          logger.info(`[Ticket Creation] Full role assignment complete for ticket ${ticket.id}`);
        } catch (error) {
          logger.error('[Ticket Creation] Error during full role assignment:', error);
        }
      }

      let queuedAssignee: string | null = null;
      if (!pendingFullRoleAssignment && userGroupId && !ticket.assignedTo) {
        queuedAssignee = await queueTicketAndAssignNow({ ticketId: ticket.id, userGroupId, source: 'Ticket created' });
      }

      // Sync workload mapping if ticket was assigned to a user
      const finalAssignedUserId = fraAssignedUserId || ticket.assignedTo;
      if (finalAssignedUserId && userGroupId) {
        try {
          await syncUserWorkload(finalAssignedUserId, userGroupId, boardId, userId);
          logger.info(`[Ticket Creation] Synced workload for user ${finalAssignedUserId}`);
        } catch (error) {
          logger.error('[Ticket Creation] Error syncing workload:', error);
        }
      }

      // Send notification for regular auto-assignment (non-FRA)
      // FRA notifications are handled by side-effect handlers above
      if (!pendingFullRoleAssignment && ticket.assignedTo && ticket.assignedTo !== userId) {
        const ticketsHandler = new TicketsSideEffectHandler(queryContext);
        ticketsHandler.onUpdate({
          entityId: ticket.id,
          entityType: 'tickets',
          operation: 'update',
          args: { assignedTo: ticket.assignedTo },
          previousValue: {
            assignedTo: null,
            stageName: ticket.stageName,
            statusV2: ticket.statusV2,
            eta: ticket.eta ? ticket.eta.getTime() : null,
            boardId: ticket.boardId,
            createdBy: ticket.createdBy,
            channelId: ticket.channelId,
          },
        }).catch(err => logger.error('[Ticket Creation] Non-FRA TicketsSideEffectHandler error:', err));
      }

      logger.info('analytics_event', {
        event: 'ticket_created',
        timestamp: new Date().toISOString(),
        userId: ticket.createdBy,
        userName: input.user?.name ?? null,
      });

      const duplicateDecisions = duplicateDecisionsOf(body.duplicateDecisions);
      if (!duplicateDecisions.sameAs) {
        ticketDuplicateService.persistDuplicateReferences({
          ticketId: ticket.id,
          ticketCreatedBy: ticket.createdBy,
          title,
          description,
          projectId,
          userId,
          parentTicketId,
          channelId: ticket.channelId,
          scopeFieldValues: duplicateScopeValues,
          excludeTicketIds: duplicateDecisions.notSame,
        }).catch(error => {
          logger.error('Failed to persist duplicate references for ticket', {
            ticketId: ticket.id,
            error,
          });
        });
      }

      const response: GetTicketDetailsResponse = {
        id: ticket.id,
        title: ticket.title,
        // The description as the request sent it (createTicketTx stored exactly this): the row's
        // value is sealed, and this route is not typed.
        description,
        status: ticket.statusV2 as TicketStatusV2,
        createdBy: ticket.createdBy,
        updatedBy: ticket.updatedBy,
        assignedTo: ticket.assignedTo || queuedAssignee,
        conversationId: ticket.conversationId,
        eta: ticket.eta,
        priority: ticket.priority as TicketPriority,
        metadata: ticket.metadata as Record<string, any> | null,
        closedAt: ticket.closedAt,
        closedBy: ticket.closedBy,
        xyneId: ticket.xyneId,
        projectId: ticket.projectId,
        boardId: ticket.boardId,
        stageName: ticket.stageName,
        createdAt: ticket.createdAt,
        updatedAt: ticket.updatedAt,
      };

      // After the answer, as before: persist a commit-range release's repos (logged on failure).
      void (async () => {
        try {
          const releaseTicket = isReleaseTicket(ticket.ticketType as BaseTicketType);
          const releaseBoardConfig = releaseTicket
            ? await prisma.board.findUnique({
              where: { id: boardId },
              select: { releaseTrackingMode: true },
            })
            : null;
          const releaseTrackingMode =
            releaseBoardConfig?.releaseTrackingMode ?? ReleaseTrackingMode.COMMIT_RANGE;

          if (releaseTicket && releaseTrackingMode === ReleaseTrackingMode.VERSION) {
            logger.info(`[ReleaseTrigger] skipped for ticket ${ticket.xyneId}: releaseTrackingMode=VERSION`);
          } else {
            let completeRepoRows: Array<{
              workspaceId: string;
              releaseId: string;
              mainReleaseBoardId: string;
              branch: string;
              deployedCommit: string;
              newCommit: string;
            }> = [];
            try {
              const raw = dynamicFields?.['releaseRepos'];
              const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
              if (Array.isArray(parsed)) {
                completeRepoRows = parsed
                  .map((r: any) => ({
                    workspaceId: ticket.workspaceId,
                    releaseId: ticket.id,
                    mainReleaseBoardId: String(r?.mainReleaseBoardId ?? '').trim(),
                    branch: String(r?.branch ?? '').trim(),
                    deployedCommit: String(r?.deployedCommit ?? '').trim(),
                    newCommit: String(r?.newCommit ?? '').trim(),
                  }))
                  .filter((r) => r.mainReleaseBoardId && r.branch && r.deployedCommit && r.newCommit);
                await new ReleaseRepository().createReleaseRepositories(completeRepoRows);
              }
            } catch (e) {
              logger.error(`[ReleaseTrigger] failed to persist release repos for ticket ${ticket.xyneId}: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
        } catch (e) {
          logger.error(`[ReleaseTrigger] failed for ticket ${ticket.xyneId}: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();

      return { status: 201, body: response };
    } catch (error) {
      logger.error('Error creating ticket:', error);

      if (error instanceof PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          const target = error.meta?.target as string[];
          if (target && target.includes('messageId')) {
            return { status: 409, body: {
              error: 'A ticket was already created from this message',
              code: 'DUPLICATE_SOURCE_MESSAGE',
            } };
          }
          if (target && target.includes('xyneId')) {
            return { status: 409, body: {
              error: 'Ticket ID conflict. Please try again.',
              code: 'DUPLICATE_ID',
            } };
          }
          // Client-supplied `id` (requestedTicketId) collided with an existing
          // ticket. Signal 409 so the caller can retry with a new id.
          if (!target || target.includes('id') || target.includes('PRIMARY')) {
            return { status: 409, body: {
              error: 'A ticket with this id already exists. Retry with a new id.',
              code: 'DUPLICATE_TICKET_ID',
            } };
          }
        }
      }

      return { status: 500, body: { error: 'Internal server error' } };
    }
  }

  /**
   * A Flow run group action's input, checked (the typed POST
   * /tickets/:ticketId/flow-groups/:groupId/{backlog,skip} and their Claw twins). Refusals are thrown
   * AppErrors, answered by the app's error handler.
   */
  flowGroupAction(
    user: AuthenticatedUser | undefined,
    rootTicketId: string | undefined,
    groupId: string | undefined,
  ): { rootTicketId: string; groupId: string; actorUserId: string; workspaceId: string } {
    const userId = user?.id;
    const workspaceId = user?.workspaceId;
    if (!userId || !workspaceId) {
      throw new AppError('User not authenticated', 401);
    }
    if (!rootTicketId || !groupId) {
      throw new AppError('ticketId and groupId are required', 400);
    }
    return { rootTicketId, groupId, actorUserId: userId, workspaceId };
  }

  // DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
  // /**
  //    * Update a ticket
  //    * PATCH /api/tickets/:ticketId
  //    *
  //    * Path params:
  //    * - ticketId: ID of the ticket to update
  //    * - workspaceID
  //    *
  //    * Body (at least one update field required):
  //    * - assigneeId: string - New assignee user ID
  //    * - stage: string - New stage name (must exist on ticket's board)
  //    * - groupId: string - User group ID to assign
  //    * - title: string - New title
  //    * - description: string - New description
  //    * - priority: string - LOW | MEDIUM | HIGH | CRITICAL
  //    * - status: string - TODO | STARTED | PAUSED | CANCELLED | COMPLETED
  //    * - eta: string - Due date as ISO 8601 string
  //    */
  // updateTicket = async (req: Request, res: Response): Promise<void> => {
  //   try {
  //     const outcome = await this.applyTicketUpdate(req.user, req.params.ticketId, req.body ?? {});
  //     res.status(outcome.status).json(outcome.body);
  //   } catch (error) {
  //     const errorMessage = error instanceof Error ? error.message : String(error);
  //     logger.error('[TicketController] Error updating ticket:', {
  //       error: errorMessage,
  //       ticketId: req.params.ticketId,
  //       userId: req.user?.id,
  //     });
  //     res.status(500).json({
  //       error: 'Internal server error',
  //       code: 'INTERNAL_ERROR',
  //       message: errorMessage,
  //     });
  //   }
  // };

  /**
   * A ticket's update, from the request body (POST /tickets/:ticketId, and the typed
   * POST /tickets/claw/:ticketId). `description` is plaintext or workspace-DEK ciphertext and is
   * stored as given. The answer is returned, never written: refusals as their status and body.
   */
  async applyTicketUpdate(
    user: AuthenticatedUser | undefined,
    ticketId: string | undefined,
    body: Record<string, any>,
  ): Promise<{ status: number; body: unknown }> {
    const userId = user?.id;
    if (!userId) {
      return { status: 401, body: { error: 'User not authenticated' } };
    }

    if (!ticketId) {
      return { status: 400, body: { error: 'ticketId is required (path param)' } };
    }

    const { assigneeId, stage, groupId, title, description, priority, status, eta, tags } = body;
    // Custom form-field values, keyed by field name. Accept `formFields`
    // (preferred) or the legacy `dynamicFields` alias used by the apps API.
    const rawFormFields = (body.formFields ?? body.dynamicFields) as unknown;
    let formFields: Record<string, unknown> | undefined;
    if (rawFormFields !== undefined && rawFormFields !== null) {
      if (
        typeof rawFormFields !== 'object' ||
        Array.isArray(rawFormFields)
      ) {
        return { status: 400, body: { error: 'formFields must be an object keyed by field name' } };
      }
      formFields = rawFormFields as Record<string, unknown>;
    }
    const hasFormFields = (!!formFields && Object.keys(formFields).length > 0) || body.textFields !== undefined;

    const hasScalarUpdate =
      !!assigneeId || !!stage || !!groupId || !!title || !!description ||
      !!priority || !!status || !!eta || tags !== undefined;

    if (!hasScalarUpdate && !hasFormFields) {
      return { status: 400, body: {
        error: 'At least one update field is required (assigneeId, stage, groupId, title, description, priority, status, eta, tags, or formFields)',
      } };
    }

    if (tags !== undefined && (!Array.isArray(tags) || tags.some((t: unknown) => typeof t !== 'string'))) {
      return { status: 400, body: { error: 'tags must be an array of strings' } };
    }

    // Resolve + validate custom form-field values BEFORE mutating scalar
    // fields so an invalid formFields payload fails the whole request
    // instead of leaving a half-applied update. Custom fields are persisted
    // through the shared ticketCustomFieldService — the same engine the apps
    // ticket API uses — keeping normalization, USER-reference validation,
    // versioning, and activity logging single-sourced.
    let customFieldValues: CustomFieldWritePayload | undefined;
    if (hasFormFields) {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: { boardId: true, workspaceId: true },
      });
      if (!ticket) {
        return { status: 404, body: { error: 'Ticket not found' } };
      }
      const fieldWorkspaceId = ticket.workspaceId ?? user?.workspaceId;
      if (!fieldWorkspaceId) {
        return { status: 400, body: { error: 'Unable to resolve workspace for custom field validation' } };
      }
      const partialResult = await buildPartialCustomFieldWritePayload(
        ticket.boardId,
        fieldWorkspaceId,
        formFields,
        { requireAllRequiredFields: false, textFields: body.textFields },
      );
      if (partialResult.validationErrors.length > 0) {
        return { status: 400, body: {
          error: 'Custom field validation error',
          code: 'VALIDATION_ERROR',
          details: partialResult.validationErrors,
        } };
      }
      customFieldValues = partialResult.customFieldValues;
    }

    const updates = hasScalarUpdate
      ? await ticketService.updateTicket(ticketId, userId, {
          assigneeId, stage, groupId, title, description, priority, status, eta, tags,
        })
      : [];

    if (customFieldValues) {
      await syncCustomFieldValues(ticketId, customFieldValues, userId);
      updates.push('customFields');
    }

    return { status: 200, body: { success: true, updated: updates } };
  }

  /**
   * The tags on the ticket's latest tagged email (GET /tickets/:ticketId/latest-email-tags, and
   * the typed GET /tickets/claw/:ticketId/latest-email-tags). Refusals are thrown ContractErrors.
   */
  async latestEmailTags(user: AuthenticatedUser | undefined, ticketId: string | undefined) {
    const userId = user?.id;
    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: { conversationId: true, channelId: true, workspaceId: true },
      });
      if (!ticket || ticket.workspaceId !== user?.workspaceId) {
        throw new ContractError(404, { error: 'Ticket not found' });
      }

      // ACL: Private channels require membership; public channels are open
      const channel = await this.channelRepository.findById(ticket.channelId);
      if (channel && channel.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(ticket.channelId, userId);
        if (!isParticipant) {
          throw new ContractError(403, { error: 'Access denied - you do not have permission to access this conversation' });
        }
      }

      const emailRepository = new EmailRepository();
      const emails = await emailRepository.findByConversationIdOrdered(ticket.conversationId);
      if (emails.length === 0) {
        return { groups: [] };
      }

      // Find which emails have active tags
      const taggedEmailIds = await prisma.tag.findMany({
        where: {
          sourceType: DESK_EMAIL_SOURCE_TYPE,
          sourceId: { in: emails.map(e => e.id) },
          isDeleted: false,
        },
        select: { sourceId: true },
        distinct: ['sourceId'],
      });
      const taggedIdSet = new Set(taggedEmailIds.map(t => t.sourceId));

      // Pick the latest email (emails are ordered asc) that has tags
      const latestTaggedEmail = [...emails].reverse().find(e => taggedIdSet.has(e.id));
      if (!latestTaggedEmail) {
        return { groups: [] };
      }

      const groups = await getGroupedTagsWithConfig(latestTaggedEmail.id, DESK_EMAIL_SOURCE_TYPE, deskEmailConfigKey(ticket.channelId));
      return { groups };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[TicketController] getLatestEmailTags failed:', error);
      throw new ContractError(500, { error: 'Failed to fetch email tags' });
    }
  }

  /**
   * The transfer itself, with the checked body (the typed POST
   * /tickets/:ticketId/attachments/from-conversation and its Claw twin). Refusals are thrown ContractErrors.
   */
  async transferConversationAttachments(
    user: AuthenticatedUser | undefined,
    ticketId: string,
    body: { sourceConversationId: string; sourceMessageId?: string },
  ): Promise<{ count: number }> {
    try {
      const { sourceConversationId, sourceMessageId } = body;

      const userId = user?.id;
      if (!user || !userId) throw new ContractError(401, { error: 'User not authenticated' });

      // Validate ticket exists and enforce workspace-scoped ACL
      const ticket = await this.ticketRepository.getTicketById(ticketId);
      if (!ticket) throw new ContractError(404, { error: 'Ticket not found' });
      if (ticket.workspaceId !== user.workspaceId) throw new ContractError(403, { error: 'Access denied' });

      // Validate the source conversation exists AND belongs to the caller's workspace.
      const conversation = await this.conversationRepository.findByIdAndWorkspace(
        sourceConversationId,
        user.workspaceId,
      );
      if (!conversation) throw new ContractError(400, { error: 'Source conversation not found' });

      // Enforce access to the source conversation's channel (PRIVATE = participant only).
      const sourceChannel = await this.channelRepository.findById(conversation.channelId);
      if (!sourceChannel || sourceChannel.workspaceId !== user.workspaceId) {
        throw new ContractError(400, { error: 'Source conversation not found' });
      }
      if (sourceChannel.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(
          conversation.channelId,
          userId,
        );
        if (!isParticipant) {
          throw new ContractError(403, {
            error: 'Access denied - you do not have permission to access this conversation',
            code: 'NOT_CONVERSATION_PARTICIPANT',
          });
        }
      }

      // Determine which message to pull attachments from:
      // - If caller specifies sourceMessageId (e.g. the exact triggering message), prefer that.
      // - Otherwise fall back to the conversation's initialMessageId.
      const messageId = sourceMessageId ?? conversation.initialMessageId;
      if (!messageId) return { count: 0 };

      if (sourceMessageId) {
        const sourceMessage = await this.messageRepository.findById(sourceMessageId);
        if (!sourceMessage || sourceMessage.conversationId !== sourceConversationId) {
          throw new ContractError(403, { error: 'Access denied - message does not belong to the source conversation' });
        }
      }

      const attachments = await this.messageAttachmentRepository.findByMessageId(messageId);
      if (attachments.length === 0) return { count: 0 };

      const attachmentIds = attachments.map((a) => a.id);
      await this.messageAttachmentRepository.updateManyEntityTypeAndId(
        attachmentIds,
        AttachmentEntityType.TICKET,
        ticketId,
      );

      // Re-index transferred attachments in Vespa
      this.pushVespaJobForAttachments(
        attachments.map((a) => ({ id: a.id, mimetype: a.mimetype })),
        userId,
        ticket.workspaceId,
      ).catch((err) => {
        logger.error(`[TicketController] Vespa re-index failed for attachments on ticket ${ticketId}:`, err);
      });

      logger.info(`[TicketController] Transferred ${attachments.length} attachment(s) from message ${messageId} to ticket ${ticketId}`);
      return { count: attachments.length };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[TicketController] addAttachmentsFromConversation error:', err);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  }
  /**
   * Archives the ticket as merged into `body.targetTicketId` (POST /tickets/:ticketId/merge, and
   * the typed POST /tickets/claw/:ticketId/merge). Refusals are thrown ContractErrors.
   */
  async mergeTickets(user: AuthenticatedUser | undefined, ticketId: string, body: { targetTicketId?: unknown }) {
    try {
      const { targetTicketId } = body as { targetTicketId: string };
      const userId = user?.id ?? '';

      if (!targetTicketId) throw new ContractError(400, { error: 'targetTicketId is required' });
      if (ticketId === targetTicketId) throw new ContractError(400, { error: 'Cannot merge a ticket into itself' });

      const [source, target] = await Promise.all([
        prisma.ticket.findUnique({ where: { id: ticketId } }),
        prisma.ticket.findUnique({ where: { id: targetTicketId } }),
      ]);
      if (!source) throw new ContractError(404, { error: 'Source ticket not found' });
      if (!target) throw new ContractError(404, { error: 'Target ticket not found' });
      if (source.workspaceId !== target.workspaceId) throw new ContractError(403, { error: 'Cannot merge tickets across workspaces' });
      if (source.isArchived || target.isArchived) throw new ContractError(400, { error: 'Cannot merge archived tickets' });

      const existingMapping = await prisma.ticketReferenceMapping.findFirst({
        where: { sourceTicketId: ticketId, relationType: TicketReferenceRelation.MERGED_INTO },
      });
      if (existingMapping) {
        throw new ContractError(400, { error: 'Ticket is already merged into another ticket' });
      }

      const mapping = await mergeTicketTx(ticketId, targetTicketId, userId, source, target);

      // Merging archives the source, and archived tickets no longer count toward workload.
      syncWorkloadForTicket(source, userId).catch((err) => {
        logger.error(`[Workload Sync] Failed after merging ticket ${ticketId}:`, err);
      });

      // Create Zero-side notification activities (fire-and-forget)
      TicketsSideEffectHandler.handleTicketMerged({
        sourceTicketId: ticketId,
        targetTicketId: target.id,
        sourceXyneId: source.xyneId,
        targetXyneId: target.xyneId,
        actorId: userId,
        channelId: source.channelId,
      }).catch((err) => {
        logger.error('[TicketController] Failed to create merge notification activities:', err);
      });

      logger.info('[TicketController] Ticket merged', { sourceTicketId: ticketId, targetTicketId, mappingId: mapping.id });
      return { success: true as const, mappingId: mapping.id, targetTicket: { id: target.id, title: target.title, xyneId: target.xyneId } };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[TicketController] mergeTicket error:', err);
      throw new ContractError(500, { error: 'Failed to merge ticket' });
    }
  }

  /**
   * Restores a merged ticket and removes its merge link (POST /tickets/:ticketId/unmerge, and the
   * typed POST /tickets/claw/:ticketId/unmerge). Refusals are thrown ContractErrors.
   */
  async unmergeTickets(user: AuthenticatedUser | undefined, ticketId: string) {
    try {
      const userId = user?.id ?? '';

      const ticket = await prisma.ticket.findUnique({ where: { id: ticketId } });
      if (!ticket) throw new ContractError(404, { error: 'Ticket not found' });
      if (!ticket.isArchived) throw new ContractError(400, { error: 'Ticket is not archived' });

      const mapping = await prisma.ticketReferenceMapping.findFirst({
        where: { sourceTicketId: ticketId, relationType: TicketReferenceRelation.MERGED_INTO },
        include: { targetTicket: true },
      });
      if (!mapping) throw new ContractError(400, { error: 'Ticket is not merged into another ticket' });

      await unmergeTicketTx(mapping, ticketId, userId, ticket);

      if (
        ticket.userGroupId &&
        !ticket.assignedTo &&
        ([TicketStatusV2.TODO, TicketStatusV2.STARTED, TicketStatusV2.PAUSED] as string[]).includes(ticket.statusV2)
      ) {
        const board = await prisma.board.findUnique({ where: { id: ticket.boardId }, select: { metadata: true } });
        if (!boardUsesRoleSlots(board?.metadata)) {
          await queueTicketForAutoAssign({ ticketId, userGroupId: ticket.userGroupId, source: 'Unarchived' });
        }
      }

      // Unmerging restores the source from archive, so it counts toward workload again.
      syncWorkloadForTicket(ticket, userId).catch((err) => {
        logger.error(`[Workload Sync] Failed after unmerging ticket ${ticketId}:`, err);
      });

      // Create Zero-side notification activities (fire-and-forget)
      TicketsSideEffectHandler.handleTicketUnmerged({
        sourceTicketId: ticketId,
        targetTicketId: mapping.targetTicketId,
        sourceXyneId: ticket.xyneId,
        targetXyneId: mapping.targetTicket.xyneId,
        actorId: userId,
        channelId: ticket.channelId,
      }).catch((err) => {
        logger.error('[TicketController] Failed to create unmerge notification activities:', err);
      });

      logger.info('[TicketController] Ticket unmerged', { ticketId, previousTargetId: mapping.targetTicketId });
      return { success: true as const, restoredTicket: { id: ticket.id, title: ticket.title, xyneId: ticket.xyneId, isArchived: false as const } };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[TicketController] unmergeTicket error:', err);
      throw new ContractError(500, { error: 'Failed to unmerge ticket' });
    }
  }

  /**
   * The bulk tag change itself, from the unchecked body (the typed POST /tickets/bulk-tags and
   * its Claw twin). Refusals are thrown ContractErrors.
   */
  async bulkUpdateTicketTags(
    user: AuthenticatedUser | undefined,
    body: { ticketIds?: unknown; addTags?: unknown; removeTags?: unknown },
  ) {
    try {
      const userId = user?.id;
      const workspaceId = user?.workspaceId;
      if (!userId || !workspaceId) {
        throw new ContractError(401, { error: 'User not authenticated' });
      }

      const { ticketIds, addTags, removeTags } = body;

      if (
        !Array.isArray(ticketIds) ||
        ticketIds.length === 0 ||
        ticketIds.some((id: unknown) => typeof id !== 'string')
      ) {
        throw new ContractError(400, { error: 'ticketIds must be a non-empty array of strings' });
      }

      const MAX_BULK = 1000;
      if (ticketIds.length > MAX_BULK) {
        throw new ContractError(400, { error: `ticketIds cannot exceed ${MAX_BULK} per request` });
      }

      const isStringArray = (v: unknown): boolean =>
        v === undefined || (Array.isArray(v) && v.every(t => typeof t === 'string'));
      if (!isStringArray(addTags) || !isStringArray(removeTags)) {
        throw new ContractError(400, { error: 'addTags and removeTags must be arrays of strings' });
      }

      const hasAdd = Array.isArray(addTags) && addTags.length > 0;
      const hasRemove = Array.isArray(removeTags) && removeTags.length > 0;
      if (!hasAdd && !hasRemove) {
        throw new ContractError(400, { error: 'At least one of addTags or removeTags is required' });
      }

      const result = await ticketService.bulkUpdateTicketTags(
        ticketIds as string[],
        { addTags: addTags as string[] | undefined, removeTags: removeTags as string[] | undefined },
        workspaceId,
        userId,
      );

      return { success: true as const, ...result };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[TicketController] bulkUpdateTags error:', err);
      throw new ContractError(500, { error: 'Failed to bulk update ticket tags' });
    }
  }

}




