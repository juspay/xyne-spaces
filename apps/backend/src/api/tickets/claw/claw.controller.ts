import type { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { AccessType, FormEntityType, type FormEntityValueRead } from '@xyne/shared';
import { api, type UnreadableString } from '@xyne/spec';
import type { z } from 'zod';
import { clawReader, readEach, type ClawReader } from '@/api/clawReader';
import { createTicketAnswer, updateTicketAnswer } from '@/api/tickets/tickets.controller';
import { DeskThreadCanvasController } from '@/controllers/deskThreadCanvasController';
import { createFlowRunPdf } from '@/controllers/flowRunExportController';
import { trackKanbanCounts } from '@/controllers/kanbanTicketController';
import { ReleaseReportController } from '@/controllers/releaseReportController';
import { TicketController } from '@/controllers/ticketController';
import { AnalyticsRepository } from '@/database/repositories/analyticsRepository';
import type { DbTicket } from '@/database/db';
import { findFormEntityValues } from '@/database/repositories/formEntityValueRepository';
import { ContractError, controller, file } from '@/framework/api';
import { analyticsWorkspace, resourceAccess } from '@/framework/dashboardAccess';
import { AppError } from '@/middleware/errorHandler';
import { uploadMultiple } from '@/middleware/upload';
import { backlogFlowGroup, skipFlowGroup } from '@/services/flowCascadeService';
import { getKanbanCounts } from '@/services/tickets/kanbanCountsService';
import { logger } from '@/utils/logger';

// ─── Tickets for the Claw MCP (/tickets/claw/...) ───────────────────────────────
// The same logic as the dashboard's /tickets routes (routes/tickets.ts), with the Claw login.
// As on the Express Claw mount: no route ACL; the routes that took `authorize('TICKETS', WRITE)`
// there take the same grant (resourceAccess), workflow-metrics the analytics workspace check.

const tickets = new TicketController();
const releaseReports = new ReleaseReportController();
const deskThreadCanvases = new DeskThreadCanvasController();
const analyticsRepository = new AnalyticsRepository();

/** Changing tickets (tags, Flow groups, release reports) needs the TICKETS write grant. */
const ticketsWrite = { tickets: resourceAccess('TICKETS', AccessType.WRITE) };

/** The first issue's message, as the ticket controller has always answered a bad body. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/** A bad body with the zod issues, as KanbanTicketController and DeskThreadCanvasController answer it. */
const invalidBodyWithDetails = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: 'Invalid request body', details: issues });

// ─── Kanban counts ───────────────────────────────────────────────────────────

const COUNTS_FAILED = { error: 'Failed to fetch Kanban counts' };

/** POST /tickets/claw/kanban/counts: counts per column for the active view, filters and grouping. */
export const clawKanbanCounts = controller(api.tickets.claw.kanbanCounts, { invalidRequest: invalidBodyWithDetails }, async ({ body, user }) => {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    return await getKanbanCounts({ ...body, workspaceId, currentUserId: user?.id });
  } catch (error) {
    logger.error('[KanbanTicketController] Failed to fetch Kanban counts:', error);
    throw new ContractError(500, COUNTS_FAILED);
  }
});

/** POST /tickets/claw/kanban/track-counts: the same counts over the tickets one SDLC track holds. */
export const clawKanbanTrackCounts = controller(
  api.tickets.claw.kanbanTrackCounts,
  { invalidRequest: invalidBodyWithDetails },
  async ({ body, user }) => {
    const workspaceId = user?.workspaceId;
    if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
    try {
      return await trackKanbanCounts(workspaceId, user?.id, body);
    } catch (error) {
      logger.error('[KanbanTicketController] Failed to fetch track Kanban counts:', error);
      throw new ContractError(500, COUNTS_FAILED);
    }
  },
);

// ─── Flow Run report ─────────────────────────────────────────────────────────

/** POST /tickets/claw/flow-run-export/pdf: the rows sent, drawn into a PDF download. */
export const clawFlowRunExportPdf = controller(
  api.tickets.claw.flowRunExportPdf,
  { invalidRequest: () => new ContractError(400, { error: 'Invalid flow run export data' }) },
  async ({ body }, reply) => {
    let pdf: Buffer;
    try {
      pdf = await createFlowRunPdf(body.title, body.rows);
    } catch (error) {
      logger.error('[FlowRunExportController] Failed to create PDF', error);
      throw new ContractError(500, { error: 'Failed to create flow run PDF' });
    }
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'attachment; filename="flow-runs.pdf"');
    return file(pdf);
  },
);

// ─── Boards ──────────────────────────────────────────────────────────────────

/** GET /tickets/claw/my-board-ids */
export const clawMyBoardIds = controller(api.tickets.claw.myBoardIds, async ({ user }) => tickets.myTicketBoardIds(user));

/** GET /tickets/claw/board-fields?boardId= */
export const clawBoardFields = controller(api.tickets.claw.boardFields, { invalidRequest }, async ({ query, user }) =>
  tickets.boardTicketFields(user, query.boardId ?? ''),
);

// ─── Workflow metrics ────────────────────────────────────────────────────────

/** GET /tickets/claw/workflow-metrics: workflow runs by type and status (AnalyticsController.getWorkflowMetrics). */
export const clawWorkflowMetrics = controller(
  api.tickets.claw.workflowMetrics,
  { checks: { workspace: analyticsWorkspace() } },
  async ({ query, user }) => {
    try {
      const data = await analyticsRepository.getWorkflowMetrics({
        timeRange: query.timeRange as string,
        startDate: query.startDate as string,
        endDate: query.endDate as string,
        // The workspace check (analyticsWorkspace) has run.
        workspaceId: user!.workspaceId!,
      });
      return { success: true as const, data, timestamp: new Date().toISOString() };
    } catch (error) {
      logger.error('Error fetching workflow metrics analytics:', error);
      throw new ContractError(500, {
        success: false,
        error: 'Failed to fetch workflow metrics analytics',
        timestamp: new Date().toISOString(),
      });
    }
  },
);

// ─── Tags ────────────────────────────────────────────────────────────────────

/** POST /tickets/claw/bulk-tags. A body that is not an object reads as having no `ticketIds`. */
export const clawBulkTags = controller(
  api.tickets.claw.bulkTags,
  {
    checks: ticketsWrite,
    invalidRequest: () => new ContractError(400, { error: 'ticketIds must be a non-empty array of strings' }),
  },
  async ({ body, user }) => tickets.bulkUpdateTicketTags(user, body),
);

/** GET /tickets/claw/:ticketId/latest-email-tags */
export const clawLatestEmailTags = controller(api.tickets.claw.latestEmailTags, async ({ params, user }) =>
  tickets.latestEmailTags(user, params.ticketId),
);

// ─── Flow groups ─────────────────────────────────────────────────────────────
// Refusals are AppErrors, answered by the app's error handler as on Express. Any other failure
// is answered as that handler answered it there: 500 with the error's own message.

async function settleFlowGroup<T>(settle: () => Promise<T>): Promise<T> {
  try {
    return await settle();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError((error instanceof Error && error.message) || 'Internal Server Error', 500);
  }
}

/** POST /tickets/claw/:ticketId/flow-groups/:groupId/backlog */
export const clawFlowGroupBacklog = controller(api.tickets.claw.flowGroupBacklog, { checks: ticketsWrite }, async ({ params, user }) =>
  settleFlowGroup(() => backlogFlowGroup(tickets.flowGroupAction(user, params.ticketId, params.groupId))),
);

/** POST /tickets/claw/:ticketId/flow-groups/:groupId/skip */
export const clawFlowGroupSkip = controller(api.tickets.claw.flowGroupSkip, { checks: ticketsWrite }, async ({ params, user }) =>
  settleFlowGroup(() => skipFlowGroup(tickets.flowGroupAction(user, params.ticketId, params.groupId))),
);

// ─── Attachments ─────────────────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/attachments/from-conversation */
export const clawAttachmentsFromConversation = controller(
  api.tickets.claw.attachmentsFromConversation,
  { invalidRequest },
  async ({ params, body, user }) => tickets.transferConversationAttachments(user, params.ticketId, body),
);

// ─── Release report ──────────────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/release-report/publish */
export const clawReleaseReportPublish = controller(api.tickets.claw.releaseReportPublish, { checks: ticketsWrite }, async ({ params, user }) =>
  releaseReports.publishFor(user, params.ticketId),
);

// ─── Merge ───────────────────────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/merge. A body that is not an object reads as having no `targetTicketId`. */
export const clawMerge = controller(
  api.tickets.claw.merge,
  { invalidRequest: () => new ContractError(400, { error: 'targetTicketId is required' }) },
  async ({ params, body, user }) => tickets.mergeTickets(user, params.ticketId, body),
);

/** POST /tickets/claw/:ticketId/unmerge */
export const clawUnmerge = controller(api.tickets.claw.unmerge, async ({ params, user }) => tickets.unmergeTickets(user, params.ticketId));

// ─── Canvas from the thread ──────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/canvas: starts the canvas agent; answers the new canvas at once. */
export const clawCanvasFromThread = controller(
  api.tickets.claw.canvasFromThread,
  { invalidRequest: invalidBodyWithDetails },
  async ({ params, body, user, headers }) => deskThreadCanvases.createFromThread(user, params.ticketId, body, headers.cookie),
);

// ─── Create and update ───────────────────────────────────────────────────────
// The dashboard's (api/tickets/tickets.controller.ts), `description` encrypted: claw sends it
// through the apps transit proxy, which encrypts it.

/** The description is stored under the caller's workspace DEK. */
const encryption = { resolveWorkspaceId: async (req: Request) => req.user!.workspaceId };

/** POST /tickets/claw: a new ticket (201), JSON or multipart (`files`). */
export const clawCreateTicket = controller(
  api.tickets.claw.create,
  { upload: uploadMultiple, encryption, invalidRequest },
  async ({ body, user, files, headers }, reply) =>
    createTicketAnswer({ user, body, files, supportTicket: headers['x-support-ticket'] === 'true' }, reply),
);

/** PATCH /tickets/claw/:ticketId: the dashboard's ticket update (applyTicketUpdate), `description` encrypted. */
export const clawUpdateTicket = controller(
  api.tickets.claw.update,
  { invalidRequest, encryption },
  async ({ params, body, user }) => updateTicketAnswer(user, params.ticketId, body),
);

// ─── Reads ───────────────────────────────────────────────────────────────────
// Typed reads for the Claw tools. Every model is read through the caller's ACL (clawReader);
// related rows are joined here, each by its own read.

const uniq = (values: Iterable<string | null | undefined>): string[] => [...new Set([...values].filter((value): value is string => !!value))];

/** `read()` when there are ids to read; no rows (and no query) otherwise. */
const whenAny = async <T>(ids: string[], read: () => Promise<T[]>): Promise<T[]> => (ids.length > 0 ? read() : []);

const ticketColumns = {
  id: true,
  xyneId: true,
  title: true,
  statusV2: true,
  priority: true,
  stageName: true,
  ticketType: true,
  eta: true,
  createdAt: true,
  updatedAt: true,
  firstRespondedAt: true,
  closedAt: true,
  channelId: true,
  conversationId: true,
  boardId: true,
  projectId: true,
  userGroupId: true,
  merchantId: true,
  aiCategory: true,
  aiSubCategory: true,
  isArchived: true,
  referenceTicket: true,
  assignedTo: true,
  createdBy: true,
  updatedBy: true,
  closedBy: true,
} satisfies Prisma.TicketSelect;

type TicketRow = DbTicket<{ select: typeof ticketColumns }> & { description?: UnreadableString };

type CustomFieldValue = { fieldId: string; fieldName: string | null; fieldType: string | null; value: string };

/** Custom-field values read per 100 tickets at most. */
const FIELD_VALUES_MAX = 5000;

/** A value as the answer carries it: lists (MULTI_SELECT, USER) joined, numbers, booleans and dates as text. */
const fieldText = (value: FormEntityValueRead): string | null => (value === null ? null : Array.isArray(value) ? value.join(', ') : String(value));

/** The tickets' custom-field values, each with its field's name and type (global_fields, else a legacy form_fields row). */
async function ticketFieldValues(reader: ClawReader, ticketIds: string[]): Promise<Map<string, CustomFieldValue[]>> {
  const byTicket = new Map<string, CustomFieldValue[]>();
  if (ticketIds.length === 0) return byTicket;
  const chunks: string[][] = [];
  for (let i = 0; i < ticketIds.length; i += 100) chunks.push(ticketIds.slice(i, i + 100));
  const values = (
    await readEach(chunks, async (chunk) =>
      findFormEntityValues(reader.db, {
        where: await reader.scope('formEntityValues', { entityId: { in: chunk }, entityType: FormEntityType.TICKET }),
        orderBy: { createdAt: 'asc' },
        take: FIELD_VALUES_MAX,
      }),
    )
  ).flat();
  const fieldIds = uniq(values.map((value) => value.fieldId));
  const globals = await whenAny(fieldIds, async () =>
    reader.db.globalField.findMany({
      where: await reader.scope('globalField', { id: { in: fieldIds } }),
      select: { id: true, fieldName: true, fieldType: true },
    }),
  );
  const legacyIds = fieldIds.filter((id) => !globals.some((field) => field.id === id));
  const legacy = await whenAny(legacyIds, async () =>
    reader.db.formFields.findMany({
      where: await reader.scope('formFields', { id: { in: legacyIds } }),
      select: { id: true, fieldName: true, fieldType: true },
    }),
  );
  const fields = new Map([...legacy, ...globals].map((field) => [field.id, field]));
  for (const row of values) {
    const value = fieldText(row.value);
    if (value === null) continue;
    const field = fields.get(row.fieldId);
    const list = byTicket.get(row.entityId) ?? [];
    list.push({ fieldId: row.fieldId, fieldName: field?.fieldName ?? null, fieldType: field?.fieldType ?? null, value });
    byTicket.set(row.entityId, list);
  }
  return byTicket;
}

/** The tickets as Claw reads them: the people, board, project, tags, related tickets and custom fields joined. */
async function clawTickets(reader: ClawReader, rows: TicketRow[]) {
  const ticketIds = rows.map((row) => row.id);
  const boardIds = uniq(rows.map((row) => row.boardId));
  const projectIds = uniq(rows.map((row) => row.projectId));
  const relatedIds = uniq(rows.flatMap((row) => row.referenceTicket));
  const [people, boards, projects, tags, related, fields] = await Promise.all([
    reader.users(uniq(rows.flatMap((row) => [row.assignedTo, row.createdBy, row.updatedBy, row.closedBy]))),
    whenAny(boardIds, async () =>
      reader.db.board.findMany({ where: await reader.scope('board', { id: { in: boardIds } }), select: { id: true, name: true } }),
    ),
    whenAny(projectIds, async () =>
      reader.db.project.findMany({ where: await reader.scope('project', { id: { in: projectIds } }), select: { id: true, name: true } }),
    ),
    whenAny(ticketIds, async () =>
      reader.db.ticketTag.findMany({
        where: await reader.scope('ticketTag', { ticketId: { in: ticketIds } }),
        select: { ticketId: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ),
    whenAny(relatedIds, async () =>
      reader.db.ticket.findMany({ where: await reader.scope('ticket', { id: { in: relatedIds } }), select: { id: true, xyneId: true } }),
    ),
    ticketFieldValues(reader, ticketIds),
  ]);
  const personById = new Map(people.map((person) => [person.id, person]));
  const boardById = new Map(boards.map((board) => [board.id, board]));
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const xyneIdById = new Map(related.map((ticket) => [ticket.id, ticket.xyneId]));
  const tagsByTicket = new Map<string, string[]>();
  for (const tag of tags) {
    const names = tagsByTicket.get(tag.ticketId) ?? [];
    if (!names.includes(tag.name)) names.push(tag.name);
    tagsByTicket.set(tag.ticketId, names);
  }
  const person = (id: string | null) => (id ? (personById.get(id) ?? null) : null);
  return rows.map(({ referenceTicket, description, ...columns }) => ({
    ...columns,
    assignedToUser: person(columns.assignedTo),
    createdByUser: person(columns.createdBy),
    updatedByUser: person(columns.updatedBy),
    closedByUser: person(columns.closedBy),
    board: boardById.get(columns.boardId) ?? null,
    project: projectById.get(columns.projectId) ?? null,
    tags: tagsByTicket.get(columns.id) ?? [],
    relatedTickets: referenceTicket.map((id) => ({ id, xyneId: xyneIdById.get(id) ?? null })),
    customFields: fields.get(columns.id) ?? [],
    ...(description === undefined ? {} : { description }),
  }));
}

/**
 * GET /tickets/claw: the caller's tickets matching every filter, joined. A people filter takes
 * ids and emails; one none of whose values is a user answers no tickets (as spaces-tickets did).
 */
export const clawListTickets = controller(api.tickets.claw.list, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const emails = uniq(
    [...query.assignedTo, ...query.createdBy, ...query.assignedOrCreatedBy, ...query.prReviewers, ...query.qaAssigned].filter((value) =>
      value.includes('@'),
    ),
  );
  const users = emails.length
    ? await reader.db.user.findMany({
        // Exact, as given and lowercased: the email index serves it.
        where: await reader.scope('user', { email: { in: uniq([...emails, ...emails.map((email) => email.toLowerCase())]) } }),
        select: { id: true, email: true },
      })
    : [];
  const idByEmail = new Map(users.map((row) => [row.email.toLowerCase(), row.id]));
  const unresolved = emails.filter((email) => !idByEmail.has(email.toLowerCase()));
  const userIds = (values: string[]) => uniq(values.map((value) => (value.includes('@') ? idByEmail.get(value.toLowerCase()) : value)));

  const and: Prisma.TicketWhereInput[] = [];
  const people: Array<[string[], (ids: string[]) => Prisma.TicketWhereInput]> = [
    [query.assignedTo, (ids) => ({ assignedTo: { in: ids } })],
    [query.createdBy, (ids) => ({ createdBy: { in: ids } })],
    [query.assignedOrCreatedBy, (ids) => ({ OR: [{ assignedTo: { in: ids } }, { createdBy: { in: ids } }] })],
    [query.prReviewers, (ids) => ({ assignments: { some: { userResponsibility: 'PR_REVIEWER', userId: { in: ids } } } })],
    [query.qaAssigned, (ids) => ({ assignments: { some: { userResponsibility: 'QA', userId: { in: ids } } } })],
  ];
  for (const [values, filter] of people) {
    if (values.length === 0) continue;
    const ids = userIds(values);
    if (ids.length === 0) return { tickets: [], unresolved };
    and.push(filter(ids));
  }
  if (query.search) {
    and.push({ OR: [{ title: { contains: query.search, mode: 'insensitive' } }, { xyneId: { contains: query.search, mode: 'insensitive' } }] });
  }
  if (query.statuses.length) and.push({ statusV2: { in: query.statuses } });
  if (query.priorities.length) and.push({ priority: { in: query.priorities } });
  if (query.boardIds.length) and.push({ boardId: { in: query.boardIds } });
  if (query.projectIds.length) and.push({ projectId: { in: query.projectIds } });
  if (query.stageNames.length) and.push({ stageName: { in: query.stageNames } });
  if (query.channelIds.length) and.push({ channelId: { in: query.channelIds } });
  if (query.userGroupIds.length) and.push({ userGroupId: { in: query.userGroupIds } });
  if (query.ticketTypes.length) and.push({ ticketType: { in: query.ticketTypes } });
  if (query.aiCategories.length) and.push({ aiCategory: { in: query.aiCategories } });
  if (query.tags.length) and.push({ tags: { some: { name: { in: query.tags } } } });
  if (query.merchantIds.length) and.push({ merchantId: { in: query.merchantIds } });
  else if (query.hasMerchantId !== undefined) and.push({ merchantId: query.hasMerchantId ? { not: null } : null });
  if (query.archived !== undefined) and.push({ isArchived: query.archived });
  if (query.createdAfter) and.push({ createdAt: { gte: new Date(query.createdAfter) } });
  if (query.createdBefore) and.push({ createdAt: { lt: new Date(query.createdBefore) } });
  if (query.dueAfter) and.push({ eta: { gte: new Date(query.dueAfter) } });
  if (query.dueBefore) and.push({ eta: { lte: new Date(query.dueBefore) } });

  const args = {
    where: await reader.scope('ticket', { AND: and }),
    orderBy: [query.orderBy === 'createdAt' ? { createdAt: query.order } : { updatedAt: query.order }, { id: query.order }],
    take: query.limit,
    skip: query.offset,
  };
  const rows: TicketRow[] = await reader.db.ticket.findMany({
    ...args,
    select: { ...ticketColumns, description: query.withDescription === true },
  });
  return { tickets: await clawTickets(reader, rows), unresolved };
});

/** GET /tickets/claw/refs: tickets by id, xyneId or conversation id, without their description. */
export const clawTicketRefs = controller(api.tickets.claw.refs, async ({ query, user }) => {
  const reader = clawReader(user);
  const any: Prisma.TicketWhereInput[] = [];
  if (query.ids.length) any.push({ id: { in: query.ids } });
  if (query.xyneIds.length) any.push({ xyneId: { in: query.xyneIds } });
  if (query.conversationIds.length) any.push({ conversationId: { in: query.conversationIds } });
  if (any.length === 0) return { tickets: [] };
  const tickets = await reader.db.ticket.findMany({
    where: await reader.scope('ticket', { OR: any }),
    select: { id: true, xyneId: true, title: true, channelId: true, conversationId: true, boardId: true, projectId: true },
    // A conversation holds one ticket; the cap only bounds a bad one.
    take: 300,
  });
  return { tickets };
});

/** GET /tickets/claw/:ticketId: one ticket by its id, else by its xyneId, with its description. */
export const clawGetTicket = controller(api.tickets.claw.get, { encryptAnswer: true }, async ({ params, user }) => {
  const reader = clawReader(user);
  const find = async (where: Prisma.TicketWhereInput) =>
    reader.db.ticket.findFirst({ where: await reader.scope('ticket', where), select: { ...ticketColumns, description: true } });
  const row = (await find({ id: params.ticketId })) ?? (await find({ xyneId: params.ticketId }));
  if (!row) return { ticket: null };
  const [ticket] = await clawTickets(reader, [row]);
  return { ticket: ticket ? { ...ticket, description: row.description } : null };
});
