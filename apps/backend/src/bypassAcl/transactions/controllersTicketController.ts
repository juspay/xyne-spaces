import { transaction } from '../base';
import { resolveInheritedOwner, linkCreatedEntities } from '@/sdlc/entityLinkService';
import { TicketController, prisma } from '@/controllers/ticketController';
import { composeTicketMd } from '@/utils/ticketMd';
import { GuestEntity } from '@xyne/shared';
import { TicketStatusV2, TicketPriority, MessageType, ConversationParticipation, BoardType, AttachmentEntityType } from '@xyne/shared';
import { randomUUID } from 'crypto';
import type { FormFieldChanges } from '@/automations/triggers/ticket-updated.trigger';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { CreateMessageAttachmentInput } from '@/database/repositories/messageAttachmentRepository';
import { messageClassificationQueue } from '@/queues/messageClassificationQueue';
import { UploadedFileResult } from '@/services/fileUploadService';
import { messageMetadataService } from '@/services/messageMetadataService';
import { logger } from '@/utils/logger';
import { generateTicketId } from '@/bypassAcl/transactions/ticketIdService';
import type { DbMessageAttachment, DbTicket, DbTx } from '@/database/db';
export function createTicketWithConversationTx(self: TicketController, conversationId: string, projectId: string, title: string, description: string, createdBy: string, updatedBy: string, assignedTo: string | undefined, boardId: string, statusV2: string, priority: string, messageContent: string | undefined, messageSubtype: string, metadata: Record<string, any>, entityLinkContext: { sourceId: string; sourceType: "CANVAS" | "ATTACHMENT" | "TRACK" | "FOLDER" | "LINK"; } | undefined) {
  return transaction(['Board', 'Conversation', 'ConversationParticipant', 'Message', 'Project', 'SdlcEntityLink', 'Stage', 'StageTransition', 'Ticket', 'TicketActivity', 'TicketStageEta'], 'createTicketWithConversation: ticket, system message, conversation link and entity links must commit atomically; tx is not ACL-wrapped', prisma, async (tx) => {
    // Get channelId from conversation
    const conversation = await self.conversationRepository.findById(conversationId);
    if (!conversation) {
      throw new Error(`Conversation ${conversationId} not found`);
    }
    const channelId = conversation.channelId;

    // Get workspaceId from channel
    const channelWorkspaceId = await self.channelRepository.getWorkspaceId(channelId);

    // Generate xyneId using project-scoped format
    const xyneId = await generateTicketId(tx, projectId);

    const creationMessageId = randomUUID();

    // Create ticket
    const ticket = await self.ticketRepository.createTicket({
      title,
      description,
      sourceMessageId: creationMessageId,
      createdBy,
      updatedBy,
      assignedTo: assignedTo || undefined,
      conversationId,
      channelId,
      projectId,
      workspaceId: channelWorkspaceId,
      boardId,
      statusV2: statusV2 as TicketStatusV2,
      priority: priority.toUpperCase() as TicketPriority,
      xyneId,
    }, tx);

    // Post ticket notification as SYSTEM message in conversation
    const now = new Date();
    await tx.message.create({
      data: {
        messageId: creationMessageId,
        conversationId,
        senderId: createdBy,
        workspaceId: channelWorkspaceId,
        content: messageContent || `Ticket created: ${title}`,
        msgType: MessageType.SYSTEM,
        showInChannel: false,
        metadata: {
          messageSubtype,
          ticketId: ticket.id,
          xyneId: ticket.xyneId,
          isAiGenerated: true,
          ...metadata,
        },
      },
    });

    // Update conversation reply count and set ticketId
    await tx.conversation.update({
      where: { conversationId },
      data: {
        replyCount: { increment: 1 },
        lastActivityAt: now,
        ticketId: ticket.id,
      },
    });

    // Update lastReplyAt on all participants (denormalized for userConversationsPaginatedV2)
    await tx.conversationParticipant.updateMany({
      where: { conversationId },
      data: { lastReplyAt: now },
    });

    // Add/update ticket creator as MENTIONED participant (subscribed by default)
    await tx.conversationParticipant.upsert({
      where: {
        conversationId_userId: {
          conversationId,
          userId: createdBy,
        },
      },
      create: {
        id: randomUUID(),
        conversationId,
        userId: createdBy,
        workspaceId: channelWorkspaceId,
        participationType: ConversationParticipation.MENTIONED,
        isSubscribed: true,
        joinedAt: now,
        channelId,
      },
      update: {
        participationType: ConversationParticipation.MENTIONED,
        isSubscribed: true,
      },
    });

    const linkOwner = entityLinkContext ?? (await resolveInheritedOwner(tx, conversationId));
    if (linkOwner) {
      await linkCreatedEntities(
        tx,
        { owner: linkOwner, channelId, conversationId, ticketId: ticket.id },
        { workspaceId: channelWorkspaceId, userId: createdBy },
      );
    }

    await self.channelRepository.updateLastActivity(channelId);

    return ticket;
  });
}
export class TicketCreateAccessError extends Error {
  constructor(
    public readonly code: 'CHANNEL_NOT_ACCESSIBLE' | 'CHANNEL_ARCHIVED' | 'BOARD_NOT_ACCESSIBLE',
    message: string,
  ) {
    super(message);
    this.name = 'TicketCreateAccessError';
  }
}

export interface TicketCreateAccessInput {
  workspaceId: string;
  channelId: string | null | undefined;
  boardId: string | null | undefined;
  isGuest?: boolean;
  trustedChannelId?: string;
}

/**
 * Runs first inside createTicketTx. The transaction bypasses the tenant extension, and
 * TicketsACL.canCreate only looks at isArchived, so nothing else checks the caller-supplied
 * channel/board: every channel must exist in the caller's workspace (PRIVATE needs the caller as
 * a participant, same rule the source-conversation path applies) and the board must be in the
 * same workspace as the channel. Not-found and not-allowed throw the same error so ids cannot
 * be probed.
 */
async function assertTicketCreateAccess(tx: DbTx, userId: string, access: TicketCreateAccessInput) {
  const channelDenied = () =>
    new TicketCreateAccessError('CHANNEL_NOT_ACCESSIBLE', 'Access denied - you do not have permission to create tickets in this channel');
  const boardDenied = () =>
    new TicketCreateAccessError('BOARD_NOT_ACCESSIBLE', 'Access denied - you do not have permission to create tickets on this board');
  const channelId = access.channelId;
  let anchorWorkspaceId = access.workspaceId;
  let usesTrustedChannel = false;

  if (channelId) {
    const channel = await tx.channel.findUnique({
      where: { id: channelId },
      select: { workspaceId: true, visibility: true, isArchived: true },
    });
    if (!channel) throw channelDenied();
    if (access.trustedChannelId === channelId) {
      usesTrustedChannel = true;
      anchorWorkspaceId = channel.workspaceId;
    } else {
      if (channel.workspaceId !== access.workspaceId) throw channelDenied();
      if (access.isGuest) {
        const grant = await tx.guestAccess.findUnique({
          where: {
            userId_accessibleEntityId_accessibleEntityType: {
              userId,
              accessibleEntityId: channelId,
              accessibleEntityType: GuestEntity.CHANNEL,
            },
          },
          select: { workspaceId: true },
        });
        const hasGrant = grant?.workspaceId === access.workspaceId;
        const participant = hasGrant
          ? null
          : await tx.channelParticipant.findUnique({ where: { channelId_userId: { channelId, userId } }, select: { id: true } });
        if (!hasGrant && !participant) throw channelDenied();
      } else if (channel.visibility === 'PRIVATE') {
        const membership = await tx.channelParticipant.findUnique({
          where: { channelId_userId: { channelId, userId } },
          select: { id: true },
        });
        if (!membership) throw channelDenied();
      }
    }
    if (channel.isArchived) {
      throw new TicketCreateAccessError('CHANNEL_ARCHIVED', 'Cannot create tickets in an archived channel');
    }
  }

  if (access.boardId) {
    const board = await tx.board.findUnique({ where: { id: access.boardId }, select: { workspaceId: true, projectId: true } });
    if (!board || board.workspaceId !== anchorWorkspaceId) throw boardDenied();

    if (!access.isGuest && !usesTrustedChannel) {
      const inProject = await tx.channel.findFirst({
        where: { projectId: board.projectId, participants: { some: { userId } } },
        select: { id: true },
      });
      if (!inProject) {
        throw new TicketCreateAccessError('BOARD_NOT_ACCESSIBLE', 'Access denied - you must be a project participant to create tickets');
      }
    }
  }
}

export function createTicketTx(projectId: string, sourceConversationId: string | undefined, validatedConversation: any, self: TicketController, requestedTicketId: string | undefined, title: string, description: string, userId: string, finalAssignedTo: string | undefined, userGroupId: string | undefined, boardId: string, effectiveStatusV2: TicketStatusV2, priority: TicketPriority | undefined, eta: Date | undefined, metadata: Record<string, unknown> | undefined, closedAt: Date | undefined, closedBy: string | undefined, sourceMessageId: string | undefined, effectiveTicketType: string | undefined, effectiveStageName: string | undefined, dynamicFields: Record<string, string | string[]>, formFieldChangesForEmit: FormFieldChanges | undefined, channelId: string | undefined, excludedChatAttachmentIds: string[] | undefined, entityLinkOwner: { sourceId: string; sourceType: "CANVAS" | "ATTACHMENT" | "TRACK" | "FOLDER" | "LINK"; } | undefined, fromTicketsTab: boolean, initialMessageId: `${string}-${string}-${string}-${string}-${string}`, board: { name: string; boardType: BoardType; projectId: string; } | null, uploadedFiles: UploadedFileResult[], draftAttachmentIds: string[] | undefined, access?: TicketCreateAccessInput) {
  return transaction(['Board', 'Channel', 'Conversation', 'ConversationParticipant', 'MessageAttachment', 'Project', 'SdlcEntityLink', 'Stage', 'StageTransition', 'Ticket', 'TicketActivity', 'TicketStageEta'], 'createTicket: ticket, conversation, participant, attachment and entity-link writes must commit atomically; tx is not ACL-wrapped', prisma, async (tx) => {
    if (access) await assertTicketCreateAccess(tx, userId, access);

    // Generate xyneId using project-scoped format
    const xyneId = await generateTicketId(tx, projectId);

    let conversationId: string;
    let ticket: DbTicket;

    if (sourceConversationId) {
      const existingConversation = validatedConversation;
      // Conversation existence already validated before transaction

      conversationId = existingConversation.conversationId;
      const channelIdFromConversation = existingConversation.channelId;
      const existingConversationWorkspaceId = await self.channelRepository.getWorkspaceId(channelIdFromConversation);

      ticket = await self.ticketRepository.createTicket({
        ...(requestedTicketId && { id: requestedTicketId }),
        title,
        description,
        createdBy: userId,
        updatedBy: userId,
        assignedTo: finalAssignedTo,
        conversationId,
        channelId: channelIdFromConversation,
        projectId,
        workspaceId: existingConversationWorkspaceId,
        userGroupId,
        boardId,
        statusV2: effectiveStatusV2,
        priority,
        eta,
        metadata,
        closedAt,
        closedBy,
        xyneId,
        sourceMessageId: sourceMessageId ?? existingConversation.initialMessageId ?? undefined,
        ticketType: effectiveTicketType,
        stageName: effectiveStageName,
        dynamicFields: dynamicFields as Record<string, string>,
        formFieldChanges: formFieldChangesForEmit,
      }, tx);

      const ticketMd = await composeTicketMd(ticket);

      // Update conversation with ticketId and ticket_md
      await tx.conversation.update({
        where: { conversationId: existingConversation.conversationId },
        data: { ticketId: ticket.id, ticket_md: ticketMd },
      });

      // Add/update ticket creator as MENTIONED participant (subscribed by default)
      await db.conversationParticipant.upsert({
        where: {
          conversationId_userId: {
            conversationId,
            userId,
          },
        },
        create: {
          id: randomUUID(),
          conversationId,
          userId,
          workspaceId: existingConversationWorkspaceId,
          participationType: ConversationParticipation.MENTIONED,
          isSubscribed: true,
          joinedAt: new Date(),
          channelId,
        },
        update: {
          participationType: ConversationParticipation.MENTIONED,
          isSubscribed: true,
        },
      });

      if (existingConversation.initialMessageId) {
        const initialMessage = await self.messageRepository.findById(existingConversation.initialMessageId);

        if (initialMessage) {
          const existingMetadata = (initialMessage.metadata as Record<string, unknown>) || {};
          await self.messageRepository.update(existingConversation.initialMessageId, {
            metadata: {
              ...existingMetadata,
              ticketId: ticket.id,
            },
          });
        }
      }

      // Get existing CHAT attachments from the FIRST MESSAGE ONLY and convert them to TICKET attachments (excluding any that user chose to exclude)
      let existingChatAttachments: DbMessageAttachment[] = [];

      if (existingConversation.initialMessageId) {
        // Only get attachments from the initial/first message of the conversation
        existingChatAttachments = await self.messageAttachmentRepository.findByMessageId(
          existingConversation.initialMessageId
        );
      }

      // Filter out excluded attachments
      const attachmentsToConvert = existingChatAttachments.filter(attachment =>
        !(excludedChatAttachmentIds || []).includes(attachment.id)
      );

      // Update existing CHAT attachments to TICKET attachments (atomic operation)
      if (attachmentsToConvert.length > 0) {
        const attachmentIdsToConvert = attachmentsToConvert.map(attachment => attachment.id);
        await self.messageAttachmentRepository.updateManyEntityTypeAndId(
          attachmentIdsToConvert,
          AttachmentEntityType.TICKET,
          ticket.id
        );
      }

      // If there were any excluded attachments, they remain as CHAT attachments
      // (they won't be deleted since the conversation still exists)

      const linkOwner =
        entityLinkOwner ?? (await resolveInheritedOwner(tx, conversationId));
      if (linkOwner) {
        await linkCreatedEntities(
          tx,
          {
            owner: linkOwner,
            channelId: channelIdFromConversation,
            conversationId,
            ticketId: ticket.id,
          },
          { workspaceId: existingConversationWorkspaceId, userId },
        );
      }
    } else {
      let doNotPostToChannel = false;
      if (fromTicketsTab) {
        const channelSetting = await tx.channel.findUnique({
          where: { id: channelId! },
          select: { showTicketsTabTicketsInChat: true },
        });
        doNotPostToChannel = channelSetting?.showTicketsTabTicketsInChat === false;
      }
      const conversation = await self.conversationRepository.create({
        channelId: channelId!,
        createdBy: userId,
        initialMessageId,
        doNotPostToChannel,
      });

      conversationId = conversation.conversationId;

      const newConversationWorkspaceId = await self.channelRepository.getWorkspaceId(channelId!);

      ticket = await self.ticketRepository.createTicket({
        ...(requestedTicketId && { id: requestedTicketId }),
        title,
        description,
        createdBy: userId,
        updatedBy: userId,
        assignedTo: finalAssignedTo,
        conversationId,
        channelId: channelId!,
        projectId,
        workspaceId: newConversationWorkspaceId,
        userGroupId,
        boardId,
        statusV2: effectiveStatusV2,
        priority,
        eta,
        metadata,
        closedAt,
        closedBy,
        xyneId,
        sourceMessageId: sourceMessageId ?? initialMessageId,
        ticketType: effectiveTicketType,
        stageName: effectiveStageName,
        dynamicFields: dynamicFields as Record<string, string>,
        formFieldChanges: formFieldChangesForEmit,
      }, tx);

      await self.messageRepository.createWithExecutionId({
        conversationId,
        senderId: userId,
        content: `Ticket created in ${board?.name || 'Unknown Board'}: ${title}`,
        msgType: MessageType.SYSTEM,
        metadata: { ticketId: ticket.id },
      }, initialMessageId);
      await messageMetadataService.syncInitialMessageMd(conversationId);

      // Ticket creation writes its message through Prisma, not a Zero mutator, so the
      // vespa-injection handler that normally triggers classification never fires here.
      // The thread has no user messages yet — the classifier reads the ticket instead.
      void messageClassificationQueue.enqueueForMessage(conversationId);

      const ticketMd = await composeTicketMd(ticket);

      // Update conversation with ticketId and ticket_md
      await tx.conversation.update({
        where: { conversationId },
        data: { ticketId: ticket.id, ticket_md: ticketMd },
      });

      // Add ticket creator as MENTIONED participant (subscribed by default)
      await tx.conversationParticipant.upsert({
        where: {
          conversationId_userId: {
            conversationId,
            userId: userId,
          },
        },
        create: {
          id: randomUUID(),
          conversationId,
          userId: userId,
          workspaceId: newConversationWorkspaceId,
          participationType: ConversationParticipation.MENTIONED,
          isSubscribed: true,
          joinedAt: new Date(),
          channelId: ticket.channelId,
        },
        update: {
          participationType: ConversationParticipation.MENTIONED,
          isSubscribed: true,
        },
      });

      let newConversationLinkOwner = entityLinkOwner;
      if (!newConversationLinkOwner && sourceMessageId) {
        const stampSourceMessage = await self.messageRepository.findById(sourceMessageId);
        if (stampSourceMessage?.conversationId) {
          newConversationLinkOwner = (await resolveInheritedOwner(
            tx,
            stampSourceMessage.conversationId,
          )) ?? undefined;
        }
      }
      if (newConversationLinkOwner) {
        await linkCreatedEntities(
          tx,
          {
            owner: newConversationLinkOwner,
            channelId: channelId!,
            conversationId,
            ticketId: ticket.id,
          },
          { workspaceId: newConversationWorkspaceId, userId },
        );
      }
    }

    // Get workspaceId from channel for attachments
    const ticketChannelWorkspaceId = channelId
      ? await self.channelRepository.getWorkspaceId(channelId)
      : '';

    // Create attachment records for uploaded files (inside transaction)
    if (uploadedFiles.length > 0) {
      const attachmentData: CreateMessageAttachmentInput[] = uploadedFiles.map(file => ({
        entityId: ticket.id,
        entityType: AttachmentEntityType.TICKET,
        originalFilename: file.originalName,
        size: file.fileSize,
        mimetype: file.mimeType,
        url: file.fileUrl,
        thumbnailUrl: file.thumbnailUrl ?? undefined,
        width: file.width,
        height: file.height,
        uploadedByUserId: userId,
        createdBy: userId,
        storageProvider: config.fileStorage.provider,
        conversationId: conversationId,
        channelId: channelId ?? null,
        workspaceId: ticketChannelWorkspaceId,
        metadata: file.metadata || {},
      }));

      await self.messageAttachmentRepository.createMany(attachmentData);

      // Fetch back to get real IDs for manual Vespa trigger
      const savedAttachments = await self.messageAttachmentRepository.findByEntityIdAndType(ticket.id, AttachmentEntityType.TICKET);
      if (savedAttachments.length > 0) {
        const attachments = savedAttachments.map(a => ({ id: a.id, mimetype: a.mimetype }));
        self.pushVespaJobForAttachments(attachments, userId, ticketChannelWorkspaceId).catch((error: any) => {
          logger.error(`[TicketController] Error pushing Vespa job for ticket attachments ${ticket.id}:`, error);
        });
      }
    }

    // Trigger Vespa job for converted chat attachments
    if (sourceConversationId) {
      // chat attachments were updated to TICKET type, we should re-index them
      const convertedAttachments = await self.messageAttachmentRepository.findByEntityIdAndType(ticket.id, AttachmentEntityType.TICKET);
      if (convertedAttachments.length > 0) {
        const attachments = convertedAttachments.map(a => ({ id: a.id, mimetype: a.mimetype }));
        self.pushVespaJobForAttachments(attachments, userId, ticketChannelWorkspaceId).catch((error: any) => {
          logger.error(`[TicketController] Error pushing Vespa job for converted attachments in ticket ${ticket.id}:`, error);
        });
      }
    }

    // Transfer draft attachments to ticket (if provided)
    if (draftAttachmentIds && draftAttachmentIds.length > 0) {
      // Validate draft attachments exist and belong to the user
      const draftAttachments = await self.messageAttachmentRepository.findByIds(draftAttachmentIds);

      if (draftAttachments.length !== draftAttachmentIds.length) {
        logger.warn(`[Ticket Creation] Some draft attachments not found: requested ${draftAttachmentIds.length}, found ${draftAttachments.length}`);
      }

      // Validate all are DRAFT attachments owned by the user
      const validDraftAttachments = draftAttachments
        .filter((attachment: DbMessageAttachment) =>
          attachment.entityType === AttachmentEntityType.DRAFT &&
          attachment.uploadedByUserId === userId
        );

      const validDraftAttachmentIds = validDraftAttachments.map(a => a.id);

      // Update draft attachments to ticket attachments
      if (validDraftAttachmentIds.length > 0) {
        await self.messageAttachmentRepository.updateManyEntityTypeAndId(
          validDraftAttachmentIds,
          AttachmentEntityType.TICKET,
          ticket.id
        );

        // Also update conversationId to associate with the new conversation
        await tx.messageAttachment.updateMany({
          where: {
            id: { in: validDraftAttachmentIds },
          },
          data: {
            conversationId: conversationId,
            channelId: channelId ?? null,
          },
        });

        const draftMessage = await db.draftMessage.findUnique({
          where: {
            id: draftAttachments[0].entityId, // All attachments belong to the same draft message
          },
        });

        if (draftMessage) {
          await db.draftMessage.delete({
            where: {
              id: draftMessage.id,
            },
          });
        }

        logger.info(`[Ticket Creation] Transferred ${validDraftAttachmentIds.length} draft attachments to ticket ${ticket.id}`);

        // Trigger Vespa re-indexing for transferred draft attachments
        const attachments = validDraftAttachments.map(a => ({ id: a.id, mimetype: a.mimetype }));
        self.pushVespaJobForAttachments(attachments, userId!, ticketChannelWorkspaceId).catch((error: any) => {
          logger.error(`[TicketController] Error pushing Vespa job for transferred draft attachments in ticket ${ticket.id}:`, error);
        });
      }
    }

    return { ticket, conversationId };
  });
}
