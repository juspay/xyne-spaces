import { Prisma } from '@prisma/client';
import { EmailType } from '@xyne/shared';
import { UnreadableString, api } from '@xyne/spec';
import { appPermission } from '@/apps/access';
import { config } from '@/config/env';
import type { DbTicket } from '@/database/db';
import { repositories } from '@/database/repositories';
import { findFormEntityValues, type FormEntityValueRecord } from '@/database/repositories/formEntityValueRepository';
import type { TicketCustomFormData } from '@/database/repositories/formsRepository';
import { ContractError, controller } from '@/framework/api';
import { extractEmailAddress } from '@/utils/email';
import { textHashOrNull } from '@/utils/formEntityValueHash';
import { sealedFieldText } from '@/utils/formEntityValueText';
import { logger } from '@/utils/logger';
import { getTicketUserInfoMap, prismaClient, userInfoOrNull } from '../../../apps/controllers/ticketController';
import { fetchTicketInfoByIdentifier, normalizeHistoryLimit } from '../../../apps/controllers/ticketController.helpers';
import { buildTicketFilterWhere, type TicketFilters } from '../../../apps/controllers/ticketFilters';
import { decodeCursor, paginateResults } from '../../../apps/core/paginationUtils';
import { validateChannelIdsAccess } from '../../../apps/middelware/channelValidation';
import type { AppCustomFormData, MerchantTicketListItem } from '../../../apps/types';
import { requireUser } from '../calls-tickets.helpers';

const appsFilesBaseUrl = `${config.backendUrl.replace(/\/$/, '')}/api/apps/files`;

const workspaceRequired = () => new ContractError(400, { error: 'Authenticated workspace is required', code: 'VALIDATION_ERROR' });
const internalError = () => new ContractError(500, { error: 'Internal server error', code: 'INTERNAL_ERROR' });

/** GET /apps/ticket/boards */
export const listBoards = controller(api.apps.ticket.boards, { checks: { permission: appPermission('tickets:read') }, parent: { kind: 'workspace' } }, async (input) => {
  const workspaceId = input.user?.workspaceId;
  if (!workspaceId) throw workspaceRequired();
  try {
    const { projectId } = input.query;
    const boards = await prismaClient.board.findMany({
      where: { workspaceId, ...(projectId ? { projectId } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, boardType: true, description: true, projectId: true, createdAt: true, updatedAt: true },
    });
    return {
      boards: boards.map((board) => ({
        boardId: board.id,
        name: board.name,
        boardType: board.boardType,
        description: board.description,
        projectId: board.projectId,
        createdAt: board.createdAt,
        updatedAt: board.updatedAt,
      })),
    };
  } catch (error) {
    logger.error('[TicketController] listBoards error:', error);
    throw internalError();
  }
});

/** GET /apps/ticket/boards/:boardId/stages */
export const listBoardStages = controller(api.apps.ticket.boardStages, { checks: { permission: appPermission('tickets:read') }, parent: { kind: 'board', from: 'params.boardId' } }, async (input) => {
  const workspaceId = input.user?.workspaceId;
  if (!workspaceId) throw workspaceRequired();
  const { boardId } = input.params;
  try {
    const board = await prismaClient.board.findFirst({ where: { id: boardId, workspaceId }, select: { id: true, name: true, projectId: true } });
    if (!board) throw new ContractError(404, { error: `Board with ID ${boardId} not found`, code: 'BOARD_NOT_FOUND' });
    const stages = await prismaClient.stage.findMany({
      where: { boardId },
      orderBy: [{ sequenceNumber: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, name: true, sequenceNumber: true, eta: true, defaultTicketStatusV2: true },
    });
    return {
      boardId: board.id,
      boardName: board.name,
      projectId: board.projectId,
      stages: stages.map((stage) => ({
        stageId: stage.id,
        name: stage.name,
        sequenceNumber: stage.sequenceNumber,
        eta: stage.eta,
        defaultTicketStatusV2: stage.defaultTicketStatusV2,
      })),
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] listBoardStages error:', error);
    throw internalError();
  }
});

interface MerchantTicketsListCursor {
  id: string;
  createdAt: number;
}

/** GET /apps/ticket/listBySender: a sender's tickets in channels the bot is in. */
export const listBySender = controller(api.apps.ticket.listBySender, { checks: { permission: appPermission('tickets:read') }, parent: { kind: 'workspace' } }, async (input) => {
  const user = requireUser(input.user);
  const { channelIds, senderEmail, limit: rawLimit, cursor } = input.query;
  try {
    const limit = Math.min(Math.max(rawLimit, 1), 100);
    const decodedCursor = decodeCursor<MerchantTicketsListCursor>(cursor);

    const access = await validateChannelIdsAccess(channelIds, user.id);
    if (!access.ok) throw new ContractError(access.status, { error: access.error, message: access.message });

    const normalizedSender = extractEmailAddress(senderEmail) ?? senderEmail.trim().toLowerCase();
    const tickets = await repositories.tickets.findTicketsByMerchantSenderEmail({
      channelIds,
      senderEmail: normalizedSender,
      limit,
      cursor: decodedCursor ? { id: decodedCursor.id, createdAt: new Date(decodedCursor.createdAt) } : undefined,
    });

    const items: MerchantTicketListItem[] = tickets.map((ticket) => {
      const metadata = ticket.metadata as { reporterEmail?: string } | null;
      return {
        ticketId: ticket.id,
        xyneId: ticket.xyneId,
        title: ticket.title,
        statusV2: ticket.statusV2,
        stageName: ticket.stageName,
        priority: ticket.priority,
        createdAt: ticket.createdAt,
        lastEmailAt: ticket.lastEmailAt,
        conversationId: ticket.conversationId,
        channelId: ticket.channelId,
        senderEmail: metadata?.reporterEmail ?? normalizedSender,
      };
    });
    const pagination = paginateResults(items, limit, (item): MerchantTicketsListCursor => ({ id: item.ticketId, createdAt: item.createdAt.getTime() }));
    return { items: pagination.items, nextCursor: pagination.nextCursor, hasMore: pagination.hasMore };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] listBySender error:', error);
    if (error instanceof Error && error.message === 'Invalid cursor format') {
      throw new ContractError(400, { error: error.message, code: 'VALIDATION_ERROR' });
    }
    throw internalError();
  }
});
/** Every field's value goes out as text, so one marked response field fits them all. */
const customFormDataForApp = (data: TicketCustomFormData | null): AppCustomFormData | null =>
  data && { ...data, fields: data.fields.map((field) => ({ ...field, value: sealedFieldText(field.value) })) };

/**
 * GET /apps/ticket/:xyneId (xyneId or id): the ticket, its assignee and creator, custom form data and
 * history, for a bot that is in the ticket's channel. A DESCRIPTION history row's value is sealed
 * (the description change as JSON text): it goes out as `valueText`, with `value` null.
 */
export const ticketInfo = controller(api.apps.ticket.info, { checks: { permission: appPermission('tickets:read') }, parent: { kind: 'workspace' } }, async (input) => {
  const workspaceId = input.user?.workspaceId;
  const userId = input.user?.id;
  const { xyneId } = input.params;
  if (!xyneId) throw new ContractError(400, { error: 'xyneId is required', code: 'VALIDATION_ERROR' });
  if (!workspaceId) throw workspaceRequired();
  if (!userId) throw new ContractError(400, { error: 'Authenticated user is required', code: 'VALIDATION_ERROR' });
  try {
    const info = await fetchTicketInfoByIdentifier(
      { identifier: xyneId, workspaceId, historyLimit: normalizeHistoryLimit(input.query.historyLimit) },
      {
        getTicketByIdentifier: repositories.tickets.getTicketByXyneIdOrId.bind(repositories.tickets),
        getTicketCustomFormData: repositories.forms.getTicketCustomFormData.bind(repositories.forms),
        getTicketHistory: repositories.tickets.getTicketHistory.bind(repositories.tickets),
      },
    );
    if (!info) throw new ContractError(404, { error: `Ticket with xyneId ${xyneId} not found`, code: 'TICKET_NOT_FOUND' });

    const channel = await repositories.channels.findById(info.ticket.channelId);
    if (!channel) throw new ContractError(404, { error: 'Channel not found', code: 'CHANNEL_NOT_FOUND' });
    if (!(await repositories.channelParticipants.isParticipant(info.ticket.channelId, userId))) {
      throw new ContractError(403, { error: 'Forbidden', message: 'Bot does not have channel access' });
    }

    // Same assignee/creator enrichment as POST /list/search, so app callers need no users lookup.
    const { assignedTo, createdBy } = info.ticket;
    const userMap = await getTicketUserInfoMap([assignedTo, createdBy]);
    return {
      ...info.ticket,
      assignedToUser: userInfoOrNull(userMap, assignedTo),
      createdByUser: userInfoOrNull(userMap, createdBy),
      customFormData: customFormDataForApp(info.customFormData),
      history: info.history.map((row) =>
        row.value instanceof UnreadableString ? { ...row, value: null, valueText: row.value } : row,
      ),
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] Error fetching ticket info:', error);
    throw internalError();
  }
});

// ─── POST /apps/ticket/list/search ─────────────────────────────────────────────

function normalizeFilterValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map(item => normalizeFilterValue(item)).sort().join('|');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value).trim().toLowerCase();
}

function matchesCustomFieldFilter(actualValue: unknown, expectedValue: unknown): boolean {
  if (Array.isArray(expectedValue)) {
    if (!Array.isArray(actualValue)) return false;
    const actualSet = new Set(actualValue.map(value => normalizeFilterValue(value)));
    return expectedValue.every(value => actualSet.has(normalizeFilterValue(value)));
  }

  if (Array.isArray(actualValue)) {
    return actualValue.some(value => normalizeFilterValue(value) === normalizeFilterValue(expectedValue));
  }

  return normalizeFilterValue(actualValue) === normalizeFilterValue(expectedValue);
}

/** Sealed text is compared by its hash, which ignores case as normalizeFilterValue does. */
function matchesStoredValue(stored: FormEntityValueRecord, expectedValue: unknown): boolean {
  if (!((stored.value as unknown) instanceof UnreadableString)) return matchesCustomFieldFilter(stored.value, expectedValue);
  return !Array.isArray(expectedValue) && stored.textHash === textHashOrNull(normalizeFilterValue(expectedValue));
}

/** The ids, of `ticketIds`, whose custom form values match every one of `customFields`. */
async function findTicketIdsByCustomFields(ticketIds: string[], customFields: Record<string, unknown>): Promise<Set<string>> {
  if (ticketIds.length === 0) {
    return new Set();
  }

  const requestedFilters = Object.entries(customFields)
    .filter(([fieldId]) => fieldId.trim().length > 0)
    .map(([fieldId, expectedValue]) => ({
      fieldId: fieldId.trim(),
      expectedValue,
    }));

  if (requestedFilters.length === 0) {
    return new Set();
  }

  const formEntityValues = await findFormEntityValues(prismaClient, {
    where: {
      entityType: 'TICKET',
      entityId: { in: ticketIds },
      fieldId: { in: requestedFilters.map(filter => filter.fieldId) },
    },
  });

  const valuesByFieldId = new Map<string, typeof formEntityValues>();
  for (const value of formEntityValues) {
    const values = valuesByFieldId.get(value.fieldId) ?? [];
    values.push(value);
    valuesByFieldId.set(value.fieldId, values);
  }

  let candidateIds: Set<string> | null = null;

  for (const { fieldId, expectedValue } of requestedFilters) {
    const values = valuesByFieldId.get(fieldId) ?? [];
    const fieldMatches = new Set(
      values.filter(value => matchesStoredValue(value, expectedValue)).map(value => value.entityId),
    );

    if (candidateIds === null) {
      candidateIds = fieldMatches;
    } else {
      candidateIds = new Set<string>([...candidateIds].filter((entityId: string) => fieldMatches.has(entityId)));
    }

    if (candidateIds.size === 0) {
      return new Set();
    }
  }

  return candidateIds ?? new Set();
}

/** POST /apps/ticket/list/search: tickets by scope (channel, boards, project or merchant) and filters. */
export const searchTickets = controller(api.apps.ticket.search, { checks: { permission: appPermission('tickets:read') }, parent: { kind: 'workspace' } }, async ({ body, user }) => {
  try {
    const userId = user?.id;
    if (!userId) {
      throw new ContractError(400, { error: 'Authenticated user is required', code: 'VALIDATION_ERROR' });
    }

    const workspaceId = user?.workspaceId;
    if (!workspaceId) throw workspaceRequired();

    const { channelId, boardIds, projectId, senderEmail, senderName, filters, customFields, includeCustomFields, limit, cursor } = body;
    const channelIds = channelId ? [channelId] : [];

    // Channel scope keeps its participant ACL; board/project rely on the workspace backstop.
    if (channelIds.length > 0) {
      const access = await validateChannelIdsAccess(channelIds, userId);
      if (!access.ok) throw new ContractError(access.status, { error: access.error, message: access.message });
    }

    const decodedCursor = decodeCursor<MerchantTicketsListCursor>(cursor);

    let conversationIdsBySender: string[] | undefined;
    const emailWhere: Prisma.EmailWhereInput = {
      type: EmailType.DEFAULT,
      // Narrow the sender lookup by channel, else by workspace (the ticket query is the
      // real isolation boundary). workspaceId is now non-nullable, so scope directly to it.
      ...(channelIds.length > 0 ? { channelId: { in: channelIds } } : { workspaceId }),
    };

    if (senderEmail) {
      const normalizedSenderEmail = extractEmailAddress(senderEmail) ?? senderEmail.trim().toLowerCase();
      emailWhere.from = { contains: normalizedSenderEmail, mode: 'insensitive' };
    }

    if (senderName) {
      emailWhere.AND = [{ from: { contains: senderName.trim(), mode: 'insensitive' } }];
    }

    if (senderEmail || senderName) {
      const matchingEmails = await prismaClient.email.findMany({
        where: emailWhere,
        select: { conversationId: true },
        distinct: ['conversationId'],
      });
      conversationIdsBySender = matchingEmails.map(email => email.conversationId);

      if (conversationIdsBySender.length === 0) {
        return { items: [], hasMore: false };
      }
    }

    const where: Prisma.TicketWhereInput = {
      // Tenant-isolation backstop: board/project searches have no ACL of their own.
      workspaceId,
      isArchived: false,
      ...(channelIds.length > 0 ? { channelId: { in: channelIds } } : {}),
      ...(boardIds && boardIds.length > 0 ? { boardId: { in: boardIds } } : {}),
      ...(projectId ? { projectId } : {}),
      ...(conversationIdsBySender
        ? { conversationId: { in: conversationIdsBySender } }
        : senderEmail || senderName
          ? { conversationId: { in: [] } }
          : {}),
    };

    if (filters) {
      const normalizedFilters: TicketFilters = {
        statusV2: filters.statusV2,
        priority: filters.priority,
        stageName: filters.stageName,
        ticketType: filters.ticketType,
        assignedTo: filters.assignedTo,
        createdBy: filters.createdBy,
        userGroupId: filters.userGroupId,
        tags: filters.tags,
        merchantId: filters.merchantId,
        hasMerchantId: filters.hasMerchantId,
        isArchived: filters.isArchived,
        createdAfter: filters.createdAfter ? new Date(filters.createdAfter) : undefined,
        createdBefore: filters.createdBefore ? new Date(filters.createdBefore) : undefined,
      };
      // Merge core + related-table (tags) predicates. isArchived (if provided)
      // overrides the default false set above; createdAt range is ANDed with
      // the keyset cursor predicate below via distinct where keys.
      Object.assign(where, buildTicketFilterWhere(normalizedFilters));
    }

    if (decodedCursor) {
      where.AND = [
        {
          OR: [
            { createdAt: { lt: new Date(decodedCursor.createdAt) } },
            { createdAt: new Date(decodedCursor.createdAt), id: { lt: decodedCursor.id } },
          ],
        },
      ];
    }

    const ticketSelect = {
      id: true,
      xyneId: true,
      title: true,
      statusV2: true,
      stageName: true,
      priority: true,
      createdAt: true,
      lastEmailAt: true,
      conversationId: true,
      channelId: true,
      boardId: true,
      projectId: true,
      merchantId: true,
      assignedTo: true,
      createdBy: true,
    } as const;

    const hasCustomFieldFilters = !!(customFields && Object.keys(customFields).length > 0);
    let tickets: Array<DbTicket<{ select: typeof ticketSelect }>>;

    if (!hasCustomFieldFilters) {
      tickets = await prismaClient.ticket.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select: ticketSelect,
      });
    } else {
      const batchSize = Math.max(limit * 3, 50);
      const matchedTickets: Array<DbTicket<{ select: typeof ticketSelect }>> = [];
      let batchCursor = decodedCursor;

      while (matchedTickets.length < limit + 1) {
        const batchWhere: Prisma.TicketWhereInput = { ...where };

        if (batchCursor) {
          batchWhere.AND = [
            {
              OR: [
                { createdAt: { lt: new Date(batchCursor.createdAt) } },
                { createdAt: new Date(batchCursor.createdAt), id: { lt: batchCursor.id } },
              ],
            },
          ];
        }

        const batch = await prismaClient.ticket.findMany({
          where: batchWhere,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: batchSize,
          select: ticketSelect,
        });

        if (batch.length === 0) {
          break;
        }

        const matchingIds = await findTicketIdsByCustomFields(
          batch.map(ticket => ticket.id),
          customFields!,
        );

        for (const ticket of batch) {
          if (matchingIds.has(ticket.id)) {
            matchedTickets.push(ticket);
            if (matchedTickets.length >= limit + 1) {
              break;
            }
          }
        }

        if (batch.length < batchSize) {
          break;
        }

        const lastTicket = batch[batch.length - 1];
        batchCursor = {
          id: lastTicket.id,
          createdAt: lastTicket.createdAt.getTime(),
        };
      }

      tickets = matchedTickets;
    }

    const customFormDataByTicketId = new Map<string, TicketCustomFormData | null>();
    if (includeCustomFields) {
      await Promise.all(
        tickets
          .filter((ticket): ticket is typeof ticket & { boardId: string } => !!ticket.boardId)
          .map(async ticket => {
            const customFormData = await repositories.forms.getTicketCustomFormData(ticket.id, ticket.boardId);
            customFormDataByTicketId.set(ticket.id, customFormData);
          }),
      );
    }

    // Only the page actually returned (limit), not the +1 lookahead row.
    const userMap = await getTicketUserInfoMap(tickets.slice(0, limit).flatMap(ticket => [ticket.assignedTo, ticket.createdBy]));

    const items: MerchantTicketListItem[] = tickets.map(ticket => ({
      ticketId: ticket.id,
      xyneId: ticket.xyneId,
      title: ticket.title,
      statusV2: ticket.statusV2,
      stageName: ticket.stageName,
      priority: ticket.priority,
      createdAt: ticket.createdAt,
      lastEmailAt: ticket.lastEmailAt,
      conversationId: ticket.conversationId,
      channelId: ticket.channelId,
      boardId: ticket.boardId,
      projectId: ticket.projectId,
      merchantId: ticket.merchantId,
      assignedTo: ticket.assignedTo,
      assignedToUser: userInfoOrNull(userMap, ticket.assignedTo),
      createdBy: ticket.createdBy,
      createdByUser: userInfoOrNull(userMap, ticket.createdBy),
      ...(includeCustomFields ? { customFormData: customFormDataForApp(customFormDataByTicketId.get(ticket.id) ?? null) } : {}),
    }));

    const pagination = paginateResults(
      items,
      limit,
      (item): MerchantTicketsListCursor => ({
        id: item.ticketId,
        createdAt: item.createdAt.getTime(),
      }),
    );

    return { items: pagination.items, nextCursor: pagination.nextCursor, hasMore: pagination.hasMore };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] searchTickets error:', error);
    if (error instanceof Error && error.message === 'Invalid cursor format') {
      throw new ContractError(400, { error: error.message, code: 'VALIDATION_ERROR' });
    }
    throw internalError();
  }
});

// ─── GET /apps/ticket/:ticketId/conversation ───────────────────────────────────

interface TicketConversationCursor {
  id: string;
  createdAt: number;
}

/**
 * GET /apps/ticket/:ticketId/conversation (ticket id or xyneId): the ticket's email thread, as
 * appDeskInbound stores it (the Email table), for a bot in the ticket's channel. Attachment file
 * names are sealed; the contract opens them as the answer goes out.
 */
export const ticketConversation = controller(
  api.apps.ticket.conversation,
  { checks: { permission: appPermission('tickets:read') }, parent: { kind: 'workspace' } },
  async ({ params, query, user }) => {
    try {
      const { ticketId } = params;
      const workspaceId = user?.workspaceId;
      const userId = user?.id;
      const { limit, cursor } = query;
      const decodedCursor = decodeCursor<TicketConversationCursor>(cursor);

      if (!ticketId) throw new ContractError(400, { error: 'ticketId is required', code: 'VALIDATION_ERROR' });
      if (!workspaceId) throw workspaceRequired();
      if (!userId) throw new ContractError(400, { error: 'Authenticated user is required', code: 'VALIDATION_ERROR' });

      const ticket = await repositories.tickets.getTicketByXyneIdOrId(ticketId, workspaceId);
      if (!ticket) {
        throw new ContractError(404, { error: `Ticket ${ticketId} not found`, code: 'TICKET_NOT_FOUND' });
      }

      if (!ticket.conversationId) {
        throw new ContractError(404, { error: `Ticket ${ticketId} has no linked conversation`, code: 'CONVERSATION_NOT_FOUND' });
      }

      if (!(await repositories.channels.findById(ticket.channelId))) {
        throw new ContractError(404, { error: 'Channel not found', code: 'CHANNEL_NOT_FOUND' });
      }

      if (!(await repositories.channelParticipants.isParticipant(ticket.channelId, userId))) {
        throw new ContractError(403, { error: 'Forbidden', message: 'Bot does not have channel access' });
      }

      const emails = await repositories.emails.findManyWithForwardCursor(ticket.conversationId, limit + 1, decodedCursor);
      const attachments = await repositories.messageAttachments.findByEmailIds(emails.map(email => email.id));
      const attachmentsByEmailId = new Map<string, typeof attachments>();

      for (const attachment of attachments) {
        const existing = attachmentsByEmailId.get(attachment.entityId) ?? [];
        existing.push(attachment);
        attachmentsByEmailId.set(attachment.entityId, existing);
      }

      const pagination = paginateResults(
        emails,
        limit,
        (email): TicketConversationCursor => ({
          id: email.id,
          createdAt: email.createdAt.getTime(),
        }),
      );

      return {
        ticketId: ticket.id,
        xyneId: ticket.xyneId,
        conversationId: ticket.conversationId,
        channelId: ticket.channelId,
        items: pagination.items.map(email => ({
          id: email.id,
          type: email.type,
          subject: email.subject,
          body: email.body,
          to: email.to,
          from: email.from,
          cc: email.cc,
          bcc: email.bcc,
          replyTo: email.replyTo,
          externalThreadId: email.externalThreadId,
          externalMessageId: email.externalMessageId,
          sentByUserId: email.sentByUserId,
          attachments: (attachmentsByEmailId.get(email.id) ?? []).map(attachment => ({
            id: attachment.id,
            originalFilename: attachment.originalFilename,
            mimetype: attachment.mimetype,
            size: attachment.size,
            url: `${appsFilesBaseUrl}/download/${attachment.id}`,
            storagePath: attachment.url,
            thumbnailUrl: attachment.thumbnailUrl,
            width: attachment.width,
            height: attachment.height,
            createdAt: attachment.createdAt,
            conversationId: attachment.conversationId,
          })),
          createdAt: email.createdAt,
          updatedAt: email.updatedAt,
        })),
        nextCursor: pagination.nextCursor,
        hasMore: pagination.hasMore,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[TicketController] Error fetching ticket conversation:', error);
      if (error instanceof Error && error.message === 'Invalid cursor format') {
        throw new ContractError(400, { error: error.message, code: 'VALIDATION_ERROR' });
      }
      throw internalError();
    }
  },
);
