import type { BoardMetadata } from '@xyne/shared';
import { TicketStatusV2, resolveParentOption } from '@xyne/shared';
import { UnreadableString, api } from '@xyne/spec';
import { appPermission, botChannel } from '@/apps/access';
import { emitTicketUpdated } from '@/automations/triggers/ticket-updated.trigger';
import { transferTicketToBoardTx } from '@/bypassAcl/transactions/controllersTicketController';
import { repositories } from '@/database/repositories';
import {
  createFormEntityValue,
  findFormEntityValue,
  updateFormEntityValue,
} from '@/database/repositories/formEntityValueRepository';
import { ContractError, controller } from '@/framework/api';
import { dispatchEtaNotifications, etaSignalsFromResult } from '@/services/etaManagement';
import { ticketAssignmentService, primaryUserIdOf } from '@/services/ticketAssignmentService';
import { createTicketCustomFieldActivity } from '@/services/ticketCustomFieldActivityService';
import {
  buildCustomFieldWritePayload,
  resolveSavedParentValues,
  syncCustomFieldValues,
  toFormFieldChange,
  toTicketChangeValue,
  validateUserCustomFieldReferences,
  type CustomFieldWritePayload,
} from '@/services/ticketCustomFieldService';
import { boardUsesRoleSlots, queueTicketAndAssignNow, queueTicketForAutoAssign } from '@/services/assignmentDrainService';
import { ticketDuplicateService, type DuplicateScopeFieldValue } from '@/services/ticketDuplicateService';
import { ticketService } from '@/services/ticketService';
import { getTicketBotActorId } from '@/utils/etaNotificationUtils';
import { resolveFormFieldDefinitionsForForm } from '@/utils/fieldDefinition';
import { sameStoredValue } from '@/utils/formEntityValueHash';
import { toEventFieldValue } from '@/utils/formEntityValueText';
import { logger } from '@/utils/logger';
import { syncConversationTicketMdFromPrismaTicket } from '@/utils/ticketMd';
import { handleTicketAssignmentChange, syncWorkloadForTicket } from '@/utils/workloadUtils';
import { prismaClient } from '../../../apps/controllers/ticketController';
import { normalizeCustomFieldValue } from '../../../apps/controllers/ticketController.helpers';
import { emitEventToChannelApps } from '../../../apps/core/eventSubscriptionUtils';
import { createTicketWithConversation } from '../../../apps/core/ticketutils';
import { AppEventType, type AdditionalFormFieldUpdatedPayload, type BaseAppEvent } from '../../../apps/types';
import { resolveChannelId } from '../../../apps/utils/channelUtils';

// ─── Ticket writes for bots (/apps/ticket/...), bot token ──────────────────────
// The app's install must hold `tickets:write` and the bot must be in the channel the body names
// (channelId, else channelName, else conversationId), as requirePermission and
// validateChannelAccessForPost checked on the Express routes. Refusals answer as they always have.

const internalError = () => new ContractError(500, { error: 'Internal server error', code: 'INTERNAL_ERROR' });

const writeChecks = { permission: appPermission('tickets:write'), channel: botChannel({ allowDm: false }) };

/** The ticket's tags become exactly `tags` (project tags and the legacy ticket_tags mirror). */
const replaceTicketTags = async (ticketId: string, tags: string[]): Promise<void> => {
  const normalizedTags = Array.from(new Set(tags.map(tag => tag.trim()).filter(Boolean)));
  const ticket = await prismaClient.ticket.findUnique({
    where: { id: ticketId },
    select: { projectId: true, workspaceId: true },
  });
  if (!ticket) return;

  const existingMappings = await prismaClient.ticketTagMapping.findMany({
    where: { ticketId },
    select: { tagName: true },
  });

  const existingTagNames = new Set(existingMappings.map(tag => tag.tagName));
  const tagsToAdd = normalizedTags.filter(tag => !existingTagNames.has(tag));
  const tagsToRemove = existingMappings.map(tag => tag.tagName).filter(tagName => !normalizedTags.includes(tagName));

  if (tagsToAdd.length > 0) {
    if (ticket?.projectId) {
      await prismaClient.projectTag.createMany({
        data: tagsToAdd.map(name => ({ name, projectId: ticket.projectId!, workspaceId: ticket.workspaceId })),
        skipDuplicates: true,
      });

      const projectTags = await prismaClient.projectTag.findMany({
        where: {
          projectId: ticket.projectId,
          name: { in: tagsToAdd },
        },
        select: { id: true, name: true },
      });
      const tagIdByName = new Map(projectTags.map(tag => [tag.name, tag.id]));

      await prismaClient.ticketTagMapping.createMany({
        data: tagsToAdd
          .map(name => {
            const tagId = tagIdByName.get(name);
            if (!tagId) return null;
            return { ticketId, tagId, tagName: name, workspaceId: ticket.workspaceId };
          })
          .filter((value): value is { ticketId: string; tagId: string; tagName: string; workspaceId: string } => value !== null),
        skipDuplicates: true,
      });
    }

    // Mirror to legacy table while downstream consumers are still being migrated.
    await prismaClient.ticketTag.createMany({
      data: tagsToAdd.map(name => ({ ticketId, name, workspaceId: ticket.workspaceId })),
      skipDuplicates: true,
    });
  }

  if (tagsToRemove.length > 0) {
    await prismaClient.ticketTagMapping.deleteMany({
      where: {
        ticketId,
        tagName: { in: tagsToRemove },
      },
    });

    await prismaClient.ticketTag.deleteMany({
      where: {
        ticketId,
        name: { in: tagsToRemove },
      },
    });
  }
};

/** Moves the ticket to another board, then sends its ETA notifications (best-effort). */
const transferTicketToBoard = async (params: { ticketId: string; targetBoardId: string; updatedBy: string }): Promise<void> => {
  const { ticketId, targetBoardId, updatedBy } = params;
  const now = new Date();

  const currentTicket = await prismaClient.ticket.findUnique({
    where: { id: ticketId },
    select: {
      workspaceId: true,
      channelId: true,
      statusV2: true,
      assignedTo: true,
      createdBy: true,
      userGroupId: true,
      eta: true,
      metadata: true,
    },
  });
  if (!currentTicket) {
    throw new Error(`Ticket ${ticketId} not found`);
  }

  // Resolved outside the transaction: a stable bot-user lookup, not part of the
  // transactional state, and best kept off the held connection.
  const systemActorId = await getTicketBotActorId(currentTicket.workspaceId);

  const txResult = await transferTicketToBoardTx(targetBoardId, ticketId, now, updatedBy, currentTicket, systemActorId);

  // Post-commit notification dispatch - best-effort, must never affect the already-
  // committed response. Suppressed while the ticket is paused.
  if (txResult.updatedTicket.statusV2 !== TicketStatusV2.PAUSED) {
    void dispatchEtaNotifications(etaSignalsFromResult(txResult.etaResult), {
      ticketId,
      createdBy: currentTicket.createdBy,
      assignedTo: currentTicket.assignedTo,
      ticketUserGroupId: currentTicket.userGroupId,
      boardId: targetBoardId,
      actorId: updatedBy,
    }).catch(error => {
      logger.error('[TicketController] Failed to dispatch ETA notifications', { ticketId, error });
    });
  }
};

/**
 * POST /apps/ticket/createTicket (201): a ticket and the conversation it hangs off, in a channel
 * the bot is in. Optional: the message text, priority, assignee (by email) or group (by alias),
 * stage, ETA, ticket type and custom fields (`dynamicFields`).
 */
export const createTicket = controller(api.apps.ticket.createTicket, { checks: writeChecks }, async ({ body, user }, reply) => {
  try {
    const {
      title,
      description,
      projectId,
      boardId,
      channelId,
      channelName,
      priority,
      assignedToEmail,
      assignedUserGroupAlias,
      text,
      stageName: requestedStageName,
      eta: etaString,
      ticketType,
      dynamicFields,
    } = body;

    const userId = user!.id;

    const board = await repositories.boards.findById(boardId);
    if (!board) {
      throw new ContractError(404, { error: `Board with ID ${boardId} not found`, code: 'BOARD_NOT_FOUND' });
    }
    let resolvedStageName: string | undefined;
    if (requestedStageName) {
      const stage = await prismaClient.stage.findFirst({
        where: { boardId, name: requestedStageName },
        select: { name: true },
      });
      if (!stage) {
        throw new ContractError(400, {
          error: `Stage "${requestedStageName}" does not exist on board ${boardId}`,
          code: 'STAGE_NOT_FOUND',
        });
      }
      resolvedStageName = stage.name;
    }

    let etaDate: Date | undefined;
    if (etaString) {
      etaDate = new Date(etaString);
      if (etaDate <= new Date()) {
        throw new ContractError(400, { error: 'ETA must be a future date', code: 'INVALID_ETA' });
      }
    }

    let customFieldValues: CustomFieldWritePayload | undefined;
    try {
      customFieldValues = await buildCustomFieldWritePayload(boardId, user!.workspaceId!, dynamicFields);
    } catch (error) {
      throw new ContractError(400, {
        error: error instanceof Error ? error.message : 'Invalid custom field values',
        code: 'VALIDATION_ERROR',
      });
    }

    const duplicateScopeValues: DuplicateScopeFieldValue[] | undefined =
      customFieldValues && customFieldValues.fieldValues.length > 0
        ? customFieldValues.fieldValues.map(fv => ({ fieldId: fv.fieldId, value: fv.value }))
        : undefined;

    // Resolve channelId from channelName if not provided
    const resolvedChannelId = await resolveChannelId(channelId, undefined, channelName);

    const channel = await repositories.channels.findById(resolvedChannelId);
    if (!channel) {
      throw new ContractError(404, { error: `Channel with ID ${resolvedChannelId} not found`, code: 'CHANNEL_NOT_FOUND' });
    }

    // Resolve assignedToEmail to userId if provided
    let assignedTo: string | undefined;
    if (assignedToEmail) {
      const assignee = await repositories.users.findByEmail(assignedToEmail, user!.workspaceId!);
      if (!assignee) {
        throw new ContractError(404, { error: `User with email ${assignedToEmail} not found`, code: 'USER_NOT_FOUND' });
      }
      assignedTo = assignee.id;
    }

    // Resolve assignedUserGroupAlias to userGroupId if provided
    let userGroupId: string | undefined;
    if (assignedUserGroupAlias) {
      const userGroup = await repositories.userGroups.findByAlias(assignedUserGroupAlias, user!.workspaceId!);
      if (!userGroup) {
        throw new ContractError(404, {
          error: `User group with alias ${assignedUserGroupAlias} not found`,
          code: 'USER_GROUP_NOT_FOUND',
        });
      }
      userGroupId = userGroup.id;
    }

    let pendingFullRoleAssignment = false;

    if (userGroupId && !assignedTo) {
      try {
        const boardRow = await prismaClient.board.findUnique({ where: { id: boardId }, select: { metadata: true } });

        if (boardUsesRoleSlots(boardRow?.metadata)) {
          // Full role assignment will be done after ticket creation
          pendingFullRoleAssignment = true;
        }
      } catch (error) {
        logger.error('[Apps Ticket Creation] Error during auto-assignment:', error);
      }
    }

    // Create ticket with conversation using utility function
    const result = await createTicketWithConversation({
      title,
      description,
      projectId,
      boardId,
      channelId: resolvedChannelId,
      userId,
      priority,
      assignedTo,
      userGroupId,
      text,
      stageName: resolvedStageName,
      eta: etaDate,
      ticketType,
      customFieldValues,
    });

    // Check for duplicate tickets and persist references
    if (result.ticketId) {
      const createdTicketId = result.ticketId;
      // The ticket's own workspace: its text is sealed under that workspace's keys.
      prismaClient.ticket
        .findUnique({ where: { id: createdTicketId }, select: { workspaceId: true } })
        .then(created => {
          if (!created) throw new Error('Created ticket not found');
          return ticketDuplicateService.persistDuplicateReferences({
            ticketId: createdTicketId,
            ticketCreatedBy: userId,
            title,
            description,
            projectId,
            userId,
            channelId: resolvedChannelId,
            scopeFieldValues: duplicateScopeValues,
            workspaceId: created.workspaceId,
          });
        })
        .catch(error => {
          logger.error('[Apps Ticket Creation] Failed to persist duplicate references for ticket', {
            ticketId: result.ticketId,
            error,
          });
        });
    }

    let queuedAssignee: string | null = null;
    if (!pendingFullRoleAssignment && userGroupId && !assignedTo && result.ticketId) {
      queuedAssignee = await queueTicketAndAssignNow({ ticketId: result.ticketId, userGroupId, source: 'Ticket created' });
    }

    if (pendingFullRoleAssignment && userGroupId && result.ticketId) {
      try {
        const fullRoles = await ticketAssignmentService.assignFullRolesToTicket({
          ticketId: result.ticketId,
          userGroupId,
          boardId,
          createdBy: userId,
          projectId,
          channelId: resolvedChannelId,
        });
        const primaryUserId = primaryUserIdOf(fullRoles);
        if (primaryUserId) {
          queuedAssignee = primaryUserId;
          const updatedTicket = await prismaClient.ticket.update({
            where: { id: result.ticketId },
            data: { assignedTo: primaryUserId },
          });
          await syncConversationTicketMdFromPrismaTicket(prismaClient, updatedTicket);
        }
      } catch (error) {
        logger.error('[Apps Ticket Creation] Error during full role assignment:', error);
      }
    }

    reply.status(201);
    return { ...result, assignedTo: assignedTo ?? queuedAssignee };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error creating ticket:', error);

    if (error instanceof Error) {
      if (error.message.includes('not found') || error.message.includes('No stages found')) {
        throw new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
      }
    }

    throw internalError();
  }
});

/**
 * POST /apps/ticket/updateTicket: any of assignee (id or email), stage, group (id or alias), board,
 * title, description, priority, ETA, ticket type, status, archive flag, tags and custom fields.
 */
export const updateTicket = controller(api.apps.ticket.updateTicket, { checks: writeChecks }, async ({ body, user }) => {
  try {
    logger.info(`[TicketController] Received update ticket request`, { body });

    const {
      ticketId,
      assigneeId,
      assignedToEmail,
      assignedUserGroupAlias,
      stageName,
      groupId,
      title,
      description,
      priority,
      eta: etaString,
      ticketType,
      statusV2,
      boardId,
      isArchived,
      tags,
      dynamicFields,
    } = body;

    const userId = user!.id;

    logger.info(`[TicketController] Updating ticket: ${ticketId}`, {
      userId,
      assigneeId,
      assignedToEmail,
      assignedUserGroupAlias,
      stageName,
      groupId,
      boardId,
      title: !!title,
      description: !!description,
      priority,
      eta: etaString,
      ticketType,
      statusV2,
      isArchived,
      tagsCount: tags?.length,
      dynamicFieldsCount: dynamicFields ? Object.keys(dynamicFields).length : 0,
    });

    // Fetch the ticket to validate it exists and get board/project context
    const ticket = await prismaClient.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        boardId: true,
        projectId: true,
        workspaceId: true,
        conversationId: true,
        statusV2: true,
        userGroupId: true,
        assignedTo: true,
        channelId: true,
        isArchived: true,
      },
    });
    if (!ticket) {
      throw new ContractError(404, { error: `Ticket with ID ${ticketId} not found`, code: 'TICKET_NOT_FOUND' });
    }

    const targetBoardId = boardId ?? ticket.boardId;

    if (boardId) {
      const board = await repositories.boards.findById(boardId);
      if (!board) {
        throw new ContractError(404, { error: `Board with ID ${boardId} not found`, code: 'BOARD_NOT_FOUND' });
      }
    }

    // --- Validate stageName exists on the target board ---
    if (stageName) {
      const stage = await prismaClient.stage.findFirst({
        where: { boardId: targetBoardId, name: stageName },
        select: { name: true, defaultTicketStatusV2: true },
      });
      if (!stage) {
        throw new ContractError(400, {
          error: `Stage "${stageName}" does not exist on board ${targetBoardId}`,
          code: 'STAGE_NOT_FOUND',
        });
      }
    }

    // --- Validate ETA is in the future ---
    let etaDate: Date | undefined;
    if (etaString) {
      etaDate = new Date(etaString);
      if (etaDate <= new Date()) {
        throw new ContractError(400, { error: 'ETA must be a future date', code: 'INVALID_ETA' });
      }
    }

    // --- Resolve assignedToEmail to a userId ---
    let resolvedAssigneeId: string | null | undefined = assigneeId;
    if (assignedToEmail) {
      const assignee = await repositories.users.findByEmail(assignedToEmail, user!.workspaceId!);
      if (!assignee) {
        throw new ContractError(404, { error: `User with email ${assignedToEmail} not found`, code: 'USER_NOT_FOUND' });
      }
      resolvedAssigneeId = assignee.id;
    }

    // --- Resolve assignedUserGroupAlias to groupId ---
    let resolvedGroupId: string | null | undefined = groupId;
    if (groupId && !assignedUserGroupAlias) {
      const userGroup = await repositories.userGroups.findById(groupId);
      if (!userGroup || userGroup.workspaceId !== user!.workspaceId) {
        throw new ContractError(404, { error: `User group ${groupId} not found`, code: 'USER_GROUP_NOT_FOUND' });
      }
    }
    if (assignedUserGroupAlias) {
      const userGroup = await repositories.userGroups.findByAlias(assignedUserGroupAlias, user!.workspaceId!);
      if (!userGroup) {
        throw new ContractError(404, {
          error: `User group with alias ${assignedUserGroupAlias} not found`,
          code: 'USER_GROUP_NOT_FOUND',
        });
      }
      resolvedGroupId = userGroup.id;
    }

    let customFieldValues: CustomFieldWritePayload | undefined;
    try {
      customFieldValues = await buildCustomFieldWritePayload(targetBoardId, user!.workspaceId!, dynamicFields, {
        requireAllRequiredFields: false,
        ticketId: ticket.id,
      });
    } catch (error) {
      throw new ContractError(400, {
        error: error instanceof Error ? error.message : 'Invalid custom field values',
        code: 'VALIDATION_ERROR',
      });
    }

    if (isArchived === true) {
      const finalStatus = statusV2 ?? ticket.statusV2;
      if (finalStatus !== TicketStatusV2.COMPLETED && finalStatus !== TicketStatusV2.CANCELLED) {
        throw new ContractError(400, {
          error: 'Ticket must be in Completed or Cancelled status to be archived',
          code: 'INVALID_ARCHIVE_STATE',
        });
      }
    }

    // --- Execute updates ---
    if (boardId && boardId !== ticket.boardId) {
      await transferTicketToBoard({
        ticketId,
        targetBoardId: boardId,
        updatedBy: userId,
      });
      logger.info(`[TicketController] Ticket board updated: ${ticketId}`, { boardId });
    }

    // Assignee
    if (resolvedAssigneeId !== undefined) {
      if (resolvedAssigneeId === null || resolvedAssigneeId === '') {
        await repositories.tickets.updateTicketAssignee(ticketId, null, userId);
      } else {
        await ticketService.updateTicketAssignee(ticketId, userId, resolvedAssigneeId);
      }
      logger.info(`[TicketController] Ticket assignee updated: ${ticketId}`);
    }

    // Stage (updateTicketStageForWorkflow also updates statusV2 via defaultTicketStatusV2)
    if (stageName) {
      await ticketService.updateTicketStageForWorkflow(ticketId, userId, stageName);
      logger.info(`[TicketController] Ticket stage updated: ${ticketId}`);
    }

    // User group
    if (resolvedGroupId !== undefined) {
      if (resolvedGroupId === null || resolvedGroupId === '') {
        const updatedTicket = await prismaClient.ticket.update({
          where: { id: ticketId },
          data: { userGroupId: null, updatedBy: userId, updatedAt: new Date() },
        });
        await syncConversationTicketMdFromPrismaTicket(prismaClient, updatedTicket);
      } else {
        await ticketService.asignUserGroupToTicket(ticketId, userId, resolvedGroupId);
      }
      logger.info(`[TicketController] User group updated: ${ticketId}`);
    }

    // Direct field updates: title, description, priority, eta, ticketType, statusV2, isArchived
    const directUpdates: Parameters<typeof repositories.tickets.updateTicketFields>[1] = {};
    if (title !== undefined) directUpdates.title = title;
    if (description !== undefined) directUpdates.description = description;
    if (priority !== undefined) directUpdates.priority = priority;
    if (etaString === null) directUpdates.eta = null;
    else if (etaDate !== undefined) directUpdates.eta = etaDate;
    if (ticketType !== undefined) directUpdates.ticketType = ticketType;
    if (statusV2 !== undefined) directUpdates.statusV2 = statusV2;
    if (isArchived !== undefined) directUpdates.isArchived = isArchived;

    if (Object.keys(directUpdates).length > 0) {
      await repositories.tickets.updateTicketFields(ticketId, directUpdates, userId);
      logger.info(`[TicketController] Ticket direct fields updated: ${ticketId}`, { fields: Object.keys(directUpdates) });
    }

    if (
      isArchived === false &&
      ticket.isArchived &&
      ticket.userGroupId &&
      !ticket.assignedTo &&
      ([TicketStatusV2.TODO, TicketStatusV2.STARTED, TicketStatusV2.PAUSED] as string[]).includes(statusV2 ?? ticket.statusV2)
    ) {
      const board = await prismaClient.board.findUnique({ where: { id: ticket.boardId }, select: { metadata: true } });
      if (!boardUsesRoleSlots(board?.metadata)) {
        await queueTicketForAutoAssign({ ticketId, userGroupId: ticket.userGroupId, source: 'Unarchived' });
      }
    }

    // A stage move can change the status (to the stage's default status) without going through
    // updateTicketFields, which refreshes workload for direct status and archive changes. Read
    // after every update above so the refresh sees the final assignee, group and board.
    // Best-effort: a failed refresh must not fail the update.
    if (stageName) {
      try {
        const current = await prismaClient.ticket.findUnique({
          where: { id: ticketId },
          select: { id: true, assignedTo: true, userGroupId: true, boardId: true },
        });
        if (current) await syncWorkloadForTicket(current, userId);
      } catch (error) {
        logger.error(`[Workload Sync] Failed after status or archive change on ticket ${ticketId}:`, error);
      }
    }

    if (tags !== undefined) {
      await replaceTicketTags(ticketId, tags);
      logger.info(`[TicketController] Ticket tags replaced: ${ticketId}`, { tagsCount: tags.length });
    }

    if (customFieldValues && customFieldValues.fieldValues.length > 0) {
      await syncCustomFieldValues(ticketId, customFieldValues, userId);
      logger.info(`[TicketController] Ticket custom fields updated: ${ticketId}`, {
        fields: customFieldValues.fieldValues.length,
      });
    }

    const effectiveGroupId = resolvedGroupId !== undefined ? (resolvedGroupId === '' ? null : resolvedGroupId) : ticket.userGroupId;
    const shouldAutoAssign =
      !resolvedAssigneeId && effectiveGroupId && ((boardId && boardId !== ticket.boardId) || resolvedGroupId !== undefined);

    if (shouldAutoAssign) {
      try {
        const boardRow = await prismaClient.board.findUnique({
          where: { id: targetBoardId },
          select: { metadata: true },
        });
        const boardMetadata = boardRow?.metadata as BoardMetadata | undefined;

        if (
          (Array.isArray(boardMetadata?.assignmentRoles) && boardMetadata!.assignmentRoles!.length > 0) ||
          boardMetadata?.fullRoleAssignment === true
        ) {
          const fullRoles = await ticketAssignmentService.assignFullRolesToTicket({
            ticketId,
            userGroupId: effectiveGroupId,
            boardId: targetBoardId,
            createdBy: userId,
            projectId: ticket.projectId,
            channelId: ticket.channelId,
          });
          const primaryUserId = primaryUserIdOf(fullRoles);
          if (primaryUserId) {
            const updatedTicket = await prismaClient.ticket.update({
              where: { id: ticketId },
              data: { assignedTo: primaryUserId, updatedBy: userId, updatedAt: new Date() },
            });
            await syncConversationTicketMdFromPrismaTicket(prismaClient, updatedTicket);
          }
        } else if (effectiveGroupId !== ticket.userGroupId || resolvedAssigneeId !== undefined || !ticket.assignedTo) {
          if (
            effectiveGroupId !== ticket.userGroupId &&
            resolvedAssigneeId === undefined &&
            ticket.assignedTo &&
            !(isArchived ?? ticket.isArchived) &&
            ([TicketStatusV2.TODO, TicketStatusV2.STARTED] as string[]).includes(statusV2 ?? ticket.statusV2)
          ) {
            await repositories.tickets.updateTicketAssignee(ticketId, null, userId);
            if (ticket.userGroupId) {
              await handleTicketAssignmentChange(null, ticket.assignedTo, ticket.userGroupId, ticket.boardId, userId);
            }
          }
          await queueTicketForAutoAssign({ ticketId, userGroupId: effectiveGroupId, source: 'Group change' });
        }
      } catch (error) {
        logger.error('[TicketController] Error during auto-assignment after ticket update:', error);
      }
    }

    return { success: true as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorStack = error instanceof Error ? error.stack : undefined;
    logger.error('[TicketController] Error updating ticket:', {
      error: errorMessage,
      stack: errorStack,
      ticketId: body.ticketId,
      userId: user?.id,
    });
    throw new ContractError(500, {
      error: 'Internal server error',
      code: 'INTERNAL_ERROR',
      message: errorMessage,
    });
  }
});

/**
 * POST /apps/ticket/updateFormField: one custom form field of a ticket, by field name. Used by
 * external systems (like Genius); emits ADDITIONAL_FORM_FIELD_UPDATED to the channel's apps and
 * TICKET_UPDATED to automations.
 */
export const updateFormField = controller(api.apps.ticket.updateFormField, { checks: writeChecks }, async ({ body, user }) => {
  try {
    const { ticketId, fieldName, fieldValue, channelId, channelName, conversationId } = body;

    const workspaceId = user?.workspaceId;
    const userId = user?.id;
    if (!workspaceId || !userId) {
      throw new ContractError(401, { error: 'Unauthorized', code: 'UNAUTHORIZED' });
    }

    // Validate required fields
    if (!ticketId || typeof ticketId !== 'string') {
      throw new ContractError(400, { error: 'ticketId is required', code: 'VALIDATION_ERROR' });
    }
    if (!fieldName || typeof fieldName !== 'string') {
      throw new ContractError(400, { error: 'fieldName is required', code: 'VALIDATION_ERROR' });
    }
    if (fieldValue === undefined || fieldValue === null) {
      throw new ContractError(400, { error: 'fieldValue is required', code: 'VALIDATION_ERROR' });
    }
    if (!channelId && !channelName && !conversationId) {
      throw new ContractError(400, { error: 'Either channelId, channelName, or conversationId is required', code: 'VALIDATION_ERROR' });
    }

    logger.info(`[TicketController] Updating form field: ${fieldName} on ticket ${ticketId}`);

    // Fetch ticket to get board context and conversation.
    // Scope the lookup to the caller's workspace.
    const ticket = await prismaClient.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, boardId: true, conversationId: true, workspaceId: true, channelId: true, projectId: true, createdBy: true },
    });

    if (!ticket) {
      throw new ContractError(404, { error: `Ticket ${ticketId} not found`, code: 'TICKET_NOT_FOUND' });
    }

    // Authorize against the TARGET ticket's own channel, not the channel supplied in the
    // request body, so the authorized object equals the mutated object. PUBLIC channel = any
    // workspace member; PRIVATE = participant only.
    const ticketChannelId =
      ticket.channelId ??
      (ticket.conversationId ? ((await repositories.conversations.findById(ticket.conversationId))?.channelId ?? null) : null);
    if (ticketChannelId) {
      const ticketChannel = await repositories.channels.findById(ticketChannelId);
      if (!ticketChannel || ticketChannel.workspaceId !== workspaceId) {
        throw new ContractError(404, { error: `Ticket ${ticketId} not found`, code: 'TICKET_NOT_FOUND' });
      }
      if (ticketChannel.visibility === 'PRIVATE') {
        const isParticipant = await repositories.channelParticipants.isParticipant(ticketChannelId, userId);
        if (!isParticipant) {
          throw new ContractError(403, { error: 'Access denied - not a channel participant', code: 'FORBIDDEN' });
        }
      }
    }

    // Get form mapping for this board
    const formMapping = await prismaClient.formContextMapping.findFirst({
      where: { contextId: ticket.boardId, contextType: 'BOARD', entityType: 'TICKET' },
      select: { formId: true },
    });

    if (!formMapping) {
      throw new ContractError(404, { error: 'No form configured for board', code: 'FORM_NOT_FOUND' });
    }

    const formFields = await resolveFormFieldDefinitionsForForm(prismaClient, formMapping.formId);
    const field = formFields.find(f => f.fieldName === fieldName);

    if (!field) {
      throw new ContractError(404, { error: `Field "${fieldName}" not found`, code: 'FIELD_NOT_FOUND' });
    }

    let normalizedFieldValue: ReturnType<typeof normalizeCustomFieldValue>;
    try {
      if (field.parentOptionId) {
        const branchLink = resolveParentOption(formFields, field.parentOptionId);
        const savedParentValues = branchLink
          ? await resolveSavedParentValues({
              ticketId,
              fieldIds: [branchLink.parentField.id],
              contextId: ticket.boardId,
            })
          : new Map<string, string>();
        const parentEffectiveValue = branchLink ? (savedParentValues.get(branchLink.parentField.id) ?? null) : null;
        if (!branchLink || branchLink.option.value !== parentEffectiveValue) {
          throw new Error(`Field "${field.fieldName}" is not applicable for the currently selected value of its parent field`);
        }
      }
      normalizedFieldValue = normalizeCustomFieldValue(field, fieldValue);
      await validateUserCustomFieldReferences(
        [
          {
            fieldName: field.fieldName,
            fieldType: field.fieldType,
            value: normalizedFieldValue.value,
          },
        ],
        ticket.workspaceId,
      );
    } catch (error) {
      throw new ContractError(400, {
        error: error instanceof Error ? error.message : 'Invalid form field value',
        code: 'VALIDATION_ERROR',
      });
    }

    const timestamp = new Date();
    const stringValue = normalizedFieldValue.fieldValue;

    // Upsert the form entity value
    const existing = await findFormEntityValue(prismaClient, {
      where: { entityId: ticketId, entityType: 'TICKET', fieldId: field.id },
    });
    const existingValue = existing ? existing.value : undefined;

    if (existing) {
      await updateFormEntityValue(prismaClient, existing.id, {
        fieldType: field.fieldType,
        value: normalizedFieldValue.value,
        updatedAt: timestamp,
      });
    } else {
      await createFormEntityValue(prismaClient, {
        id: `fev_${ticketId}_${field.id}_${Date.now()}`,
        entityId: ticketId,
        entityType: 'TICKET',
        formId: formMapping.formId,
        fieldId: field.id,
        fieldType: field.fieldType,
        value: normalizedFieldValue.value,
        workspaceId: ticket.workspaceId,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }

    await createTicketCustomFieldActivity({
      ticketId,
      fieldName: field.fieldName,
      fieldType: field.fieldType,
      oldValue: existingValue,
      newValue: normalizedFieldValue.value,
      updatedBy: userId,
      timestamp,
    });

    logger.info(`[TicketController] Form field "${fieldName}" updated on ticket ${ticketId}`);

    // Emit ADDITIONAL_FORM_FIELD_UPDATED event to the apps in the ticket's channel
    // Apps (like Genius) filter by fieldName and boardName to handle specific cases
    try {
      const board = await prismaClient.board.findUnique({
        where: { id: ticket.boardId },
        select: { id: true, name: true },
      });

      const conversation = ticket.conversationId
        ? await prismaClient.conversation.findUnique({
            where: { conversationId: ticket.conversationId },
            select: { channelId: true },
          })
        : null;

      if (board) {
        const payload: AdditionalFormFieldUpdatedPayload = {
          ticketId,
          conversationId: ticket.conversationId || '',
          channelId: conversation?.channelId || '',
          boardId: ticket.boardId,
          boardName: board.name,
          fieldName,
          fieldValue: stringValue,
          previousValue: toEventFieldValue(existingValue) || undefined,
          updatedBy: userId,
          workspaceId,
        };

        const event: BaseAppEvent = {
          eventType: AppEventType.ADDITIONAL_FORM_FIELD_UPDATED,
          payload,
          timestamp: new Date().toISOString(),
        };

        // Fire and forget - don't block the response.
        void emitEventToChannelApps(payload.channelId, event);

        logger.info(`[TicketController] Emitted ADDITIONAL_FORM_FIELD_UPDATED for field "${fieldName}" on ticket ${ticketId}`);
      }

      // Emit TICKET_UPDATED
      // Key by fieldId + fieldName + fieldName.toLowerCase() so conditions referencing
      // either the ID or the name resolve correctly.
      const prevValue = existingValue ?? null;
      const newValue = normalizedFieldValue.value ?? stringValue;
      const prevNorm = toTicketChangeValue(prevValue);
      const newNorm = toTicketChangeValue(newValue);
      const isUnchanged =
        existing && (existing.value as unknown) instanceof UnreadableString
          ? sameStoredValue(existing, newValue)
          : prevNorm === newNorm;
      if (isUnchanged) {
        return { success: true as const, fieldName, ticketId };
      }
      const changeEntry = toFormFieldChange(field.fieldType, prevValue, newValue);
      void emitTicketUpdated({
        ticket: { ...ticket, channelId: ticket.channelId ?? '', projectId: ticket.projectId ?? '', createdBy: ticket.createdBy ?? '' },
        changes: {},
        formFieldChanges: {
          [field.id]: changeEntry,
          [field.fieldName]: changeEntry,
          [field.fieldName.toLowerCase()]: changeEntry,
        },
        performedById: userId,
      });
    } catch (eventError) {
      // Don't fail the request if event emission fails
      logger.error('[TicketController] Error emitting form field update event:', eventError);
    }

    return { success: true as const, fieldName, ticketId };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] Error updating form field:', error);
    throw internalError();
  }
});

/** Turns email replies on a ticket off or on (tickets.emailReplyEnabled). */
async function setEmailReplyEnabled(
  body: { ticketId?: unknown; channelId?: unknown; channelName?: unknown; conversationId?: unknown },
  enabled: boolean,
): Promise<{ success: true; ticketId: string; emailReplyEnabled: boolean }> {
  const action = enabled ? 'Enabling' : 'Disabling';
  try {
    const { ticketId, channelId, channelName, conversationId } = body;

    if (!ticketId || typeof ticketId !== 'string') {
      throw new ContractError(400, { error: 'ticketId is required', code: 'VALIDATION_ERROR' });
    }
    if (!channelId && !channelName && !conversationId) {
      throw new ContractError(400, { error: 'Either channelId, channelName, or conversationId is required', code: 'VALIDATION_ERROR' });
    }

    logger.info(`[TicketController] ${action} email reply for ticket ${ticketId}`);

    // Fetch ticket to verify it exists
    const ticket = await prismaClient.ticket.findUnique({
      where: { id: ticketId },
      select: { id: true, workspaceId: true },
    });

    if (!ticket) {
      throw new ContractError(404, { error: `Ticket ${ticketId} not found`, code: 'TICKET_NOT_FOUND' });
    }

    // Update ticket emailReplyEnabled column
    await prismaClient.ticket.update({
      where: { id: ticketId },
      data: { emailReplyEnabled: enabled },
    });

    logger.info(`[TicketController] ${enabled ? 'Enabled' : 'Disabled'} email reply for ticket ${ticketId}`);

    return { success: true, ticketId, emailReplyEnabled: enabled };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`[TicketController] Error ${enabled ? 'enabling' : 'disabling'} email send:`, error);
    throw internalError();
  }
}

/** POST /apps/ticket/disableEmailSend */
export const disableEmailSend = controller(api.apps.ticket.disableEmailSend, { checks: writeChecks }, async ({ body }) =>
  setEmailReplyEnabled(body, false),
);

/** POST /apps/ticket/enableEmailSend */
export const enableEmailSend = controller(api.apps.ticket.enableEmailSend, { checks: writeChecks }, async ({ body }) =>
  setEmailReplyEnabled(body, true),
);
