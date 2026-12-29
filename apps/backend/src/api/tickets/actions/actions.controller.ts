import { AccessType } from '@xyne/shared';
import { UnreadableString, api } from '@xyne/spec';
import type { z } from 'zod';
import { AgentsConfig } from '@/agents/config';
import { TicketController } from '@/controllers/ticketController';
import { DatabaseClient } from '@/database/client';
import { BoardRepository } from '@/database/repositories/boardRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess, routeAcl } from '@/framework/dashboardAccess';
import { AppError } from '@/middleware/errorHandler';
import { backlogFlowGroup, skipFlowGroup } from '@/services/flowCascadeService';
import { ticketBoardService } from '@/services/ticketBoardService';
import { ticketDuplicateService } from '@/services/ticketDuplicateService';
import { suggestTicketFields } from '@/services/ticketFieldSuggestions';
import type { TicketBoardAnalysis, TicketBoardCandidate } from '@/types/ticket';
import { acquireLock, releaseLock } from '@/utils/distributedLock';
import { logger } from '@/utils/logger';

// ─── The dashboard's ticket actions (/tickets/...) ──────────────────────────────
// As mounted under /api/tickets: the route ACL (aclMiddleware.checkAccess) after the session;
// the routes that took `authorize('TICKETS', WRITE)` take the same grant (resourceAccess) after it.
// The routes Claw has twins of (api/tickets/claw) share their TicketController cores.

const prisma = DatabaseClient.getInstance();
const tickets = new TicketController();
const boardRepository = new BoardRepository();
const channelRepository = new ChannelRepository();
const channelParticipantRepository = new ChannelParticipantRepository();

const RECHECK_DUPLICATES_LOCK_TTL_SECONDS = 120;

const acl = { acl: routeAcl() };
const aclAndTicketsWrite = { acl: routeAcl(), access: resourceAccess('TICKETS', AccessType.WRITE) };

/** The first issue's message, as the ticket controller has always answered a bad body. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

// ─── Bodies checked as validate(joiSchema) checked them ─────────────────────────
// validate() (middleware/validation.ts) threw AppError(`Validation error: <message>`, 400),
// answered by the app's error handler: `{ success: false, error, timestamp }`. Joi stopped at the
// first problem; its labels read `"boards[0].id"`.

const joiLabel = (path: readonly PropertyKey[]): string =>
  path.reduce<string>((label, part) => (typeof part === 'number' ? `${label}[${part}]` : label ? `${label}.${String(part)}` : String(part)), '');

/** Joi's message for one zod issue: the schema's own message, or Joi's default after the label. */
function joiMessage(issue: z.core.$ZodIssue, labelled: boolean): string {
  if (issue.code === 'unrecognized_keys') return `"${joiLabel([...issue.path, issue.keys[0] ?? ''])}" is not allowed`;
  if (issue.path.length === 0) return '"value" must be of type object';
  return labelled ? `"${joiLabel(issue.path)}" ${issue.message}` : issue.message;
}

const joiRefusal = (labelled: boolean) => (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, {
    success: false,
    error: `Validation error: ${issues[0] ? joiMessage(issues[0], labelled) : 'Invalid request body'}`,
    timestamp: new Date().toISOString(),
  });

// ─── Boards ──────────────────────────────────────────────────────────────────

/** GET /tickets/my-board-ids */
export const ticketMyBoardIds = controller(api.tickets.actions.myBoardIds, { checks: acl }, async ({ user }) => tickets.myTicketBoardIds(user));

/** GET /tickets/board-fields?boardId= */
export const ticketBoardFields = controller(api.tickets.actions.boardFields, { checks: acl, invalidRequest }, async ({ query, user }) =>
  tickets.boardTicketFields(user, query.boardId ?? ''),
);

// ─── Tags ────────────────────────────────────────────────────────────────────

/** POST /tickets/bulk-tags. A body that is not an object reads as having no `ticketIds`. */
export const ticketBulkTags = controller(
  api.tickets.actions.bulkTags,
  {
    checks: aclAndTicketsWrite,
    invalidRequest: () => new ContractError(400, { error: 'ticketIds must be a non-empty array of strings' }),
  },
  async ({ body, user }) => tickets.bulkUpdateTicketTags(user, body),
);

/** GET /tickets/:ticketId/latest-email-tags */
export const ticketLatestEmailTags = controller(api.tickets.actions.latestEmailTags, { checks: acl }, async ({ params, user }) =>
  tickets.latestEmailTags(user, params.ticketId),
);

// ─── Duplicates ──────────────────────────────────────────────────────────────

/** A plain hit text as a box, so the one marked field carries plain and sealed text alike. */
function boxed(value: string | UnreadableString): UnreadableString;
function boxed(value: string | UnreadableString | undefined): UnreadableString | undefined;
function boxed(value: string | UnreadableString | undefined): UnreadableString | undefined {
  return typeof value === 'string' ? UnreadableString.make(value) : value;
}

/** POST /tickets/duplicates: the project's tickets that look like the new one (Jev scoring only). */
export const ticketDuplicates = controller(api.tickets.actions.duplicates, { checks: acl, invalidRequest: joiRefusal(false) }, async ({ body, derived, user }) => {
  const userId = user?.id;
  if (!userId) throw new ContractError(401, { error: 'User not authenticated' });
  const titleFacts = derived?.fields.title;
  const descriptionLength = derived?.fields.description?.textLength ?? 0;
  // The Joi messages, checked on the visible text's length.
  const refusal =
    !titleFacts || titleFacts.textIsEmpty ? 'Title is required'
    : titleFacts.textLength < 3 ? 'Title must be at least 3 characters'
    : titleFacts.textLength > 200 ? 'Title must be 200 characters or less'
    : descriptionLength > 5000 ? 'Description must be 5000 characters or less'
    : undefined;
  if (refusal) {
    throw new ContractError(400, { success: false, error: `Validation error: ${refusal}`, timestamp: new Date().toISOString() });
  }
  try {
    const { title, description, projectId, limit = 10 } = body;
    const { candidates, analysis } = await ticketDuplicateService.checkDuplicates({
      title,
      description: description ?? UnreadableString.make(''),
      projectId,
      userId,
      limit,
      jevOnly: true,
    });
    return {
      success: true as const,
      data: {
        candidates: candidates.map((candidate) => ({
          ...candidate,
          title: boxed(candidate.title),
          description: boxed(candidate.description),
          stage: boxed(candidate.stage),
        })),
        analysis,
      },
    };
  } catch (error) {
    logger.error('Error checking ticket duplicates:', error);
    throw new ContractError(500, { error: 'Failed to check ticket duplicates' });
  }
});

/**
 * POST /tickets/:ticketId/duplicates/recheck: re-runs duplicate detection for a saved ticket on
 * demand. Append-only: a newly found possible duplicate is linked, existing links are left alone.
 */
export const ticketRecheckDuplicates = controller(api.tickets.actions.recheckDuplicates, { checks: acl }, async ({ params, user }) => {
  const { ticketId } = params;
  const userId = user?.id;
  if (!userId) throw new ContractError(401, { error: 'Unauthorized' });

  try {
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { channelId: true, workspaceId: true, isArchived: true },
    });
    if (!ticket || ticket.workspaceId !== user?.workspaceId) throw new ContractError(404, { error: 'Ticket not found' });
    if (ticket.isArchived) throw new ContractError(400, { error: 'Cannot check duplicates on an archived ticket' });

    // ACL: Private channels require membership; public channels are open
    const channel = await channelRepository.findById(ticket.channelId);
    if (channel && channel.visibility === 'PRIVATE') {
      const isParticipant = await channelParticipantRepository.isParticipant(ticket.channelId, userId);
      if (!isParticipant) {
        throw new ContractError(403, { error: 'Access denied - you do not have permission to access this conversation' });
      }
    }

    // One check per ticket at a time: each runs a Vespa search plus a Jev/LLM call.
    // TTL covers a slow LLM fallback. Fails open when Redis is down, and release only
    // drops the lock this request still holds and never throws.
    const lock = await acquireLock(`ticket:duplicate-recheck:${ticketId}`, { ttlSeconds: RECHECK_DUPLICATES_LOCK_TTL_SECONDS });
    if (!lock) throw new ContractError(429, { error: 'A duplicate check is already running for this ticket.' });

    let outcome;
    try {
      outcome = await ticketDuplicateService.recheckDuplicatesForTicket(ticketId);
    } finally {
      await releaseLock(lock);
    }
    // Covers a failed search and a failed analysis alike: neither is "no duplicates".
    if (!outcome || outcome.analysis.error) throw new ContractError(502, { error: 'Duplicate check failed. Please try again.' });

    return {
      success: true as const,
      data: {
        isDuplicate: outcome.linkedTicketId !== null,
        linkedTicketId: outcome.linkedTicketId,
        candidateCount: outcome.candidateCount,
        confidence: outcome.analysis.confidence ?? 0,
      },
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] recheckTicketDuplicates error:', error);
    throw new ContractError(500, { error: 'Failed to check ticket duplicates' });
  }
});

// ─── AI suggestions ──────────────────────────────────────────────────────────

/** The project's boards, and the model's pick among them (none when the project has no board). */
async function analyzeBoardCandidates(params: {
  title: UnreadableString;
  description?: UnreadableString;
  projectId: string;
  userId: string;
}): Promise<{ candidates: TicketBoardCandidate[]; analysis: TicketBoardAnalysis }> {
  const { title, description, projectId, userId } = params;
  const boards = await boardRepository.findBoardsByProject(projectId);
  const candidates: TicketBoardCandidate[] = boards.map((board) => ({
    id: board.id,
    name: board.name,
    description: board.description || undefined,
    boardType: board.boardType || undefined,
    stageCount: undefined, // Can be populated if needed by fetching stages count
  }));
  if (candidates.length === 0) {
    return { candidates, analysis: { suggestedBoardId: null, suggestedBoardName: null } };
  }
  // Every board of a project is in the project's workspace: the model's reply is read under its keys.
  const workspaceId = boards[0]!.workspaceId;
  const analysis = await ticketBoardService.suggestBoard({ title, description }, candidates, { userId, projectId, workspaceId });
  return { candidates, analysis };
}

/** POST /tickets/suggest-board */
export const ticketSuggestBoard = controller(api.tickets.actions.suggestBoard, { checks: acl, invalidRequest: joiRefusal(false) }, async ({ body, derived, user }) => {
  try {
    const userId = user?.id;
    if (!userId) throw new ContractError(401, { error: 'User not authenticated' });
    const { title, description, projectId } = body;
    const titleFacts = derived?.fields.title;
    const descriptionLength = derived?.fields.description?.textLength ?? 0;
    // The Joi messages, checked on the visible text's length.
    const refusal =
      !titleFacts || titleFacts.textIsEmpty ? 'Title is required'
      : titleFacts.textLength < 3 ? 'Title must be at least 3 characters'
      : titleFacts.textLength > 500 ? 'Title must be 500 characters or less'
      : descriptionLength > 4000 ? 'Description must be 4000 characters or less'
      : undefined;
    if (refusal) {
      throw new ContractError(400, { success: false, error: `Validation error: ${refusal}`, timestamp: new Date().toISOString() });
    }
    const data = await analyzeBoardCandidates({ title, description, projectId, userId });
    return { success: true as const, data };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error suggesting board:', error);
    throw new ContractError(500, { error: 'Failed to suggest board' });
  }
});

/** POST /tickets/suggest-fields: `{}` when the XOR suggestions are turned off. */
export const ticketSuggestFields = controller(api.tickets.actions.suggestFields, { checks: acl, invalidRequest: joiRefusal(true) }, async ({ body, user }) => {
  try {
    if (!(await AgentsConfig.fetch()).ticketFieldSuggestionsXorEnabled) return { success: true as const, data: {} };
    const workspaceId = user?.workspaceId;
    if (!workspaceId) return { success: true as const, data: {} };
    const { title, description, boards } = body;
    return { success: true as const, data: await suggestTicketFields({ title, description, boards }, workspaceId) };
  } catch (error) {
    logger.error('Error suggesting ticket fields:', error);
    throw new ContractError(500, { error: 'Failed to suggest ticket fields' });
  }
});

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

/** POST /tickets/:ticketId/flow-groups/:groupId/backlog */
export const ticketFlowGroupBacklog = controller(api.tickets.actions.flowGroupBacklog, { checks: aclAndTicketsWrite }, async ({ params, user }) =>
  settleFlowGroup(() => backlogFlowGroup(tickets.flowGroupAction(user, params.ticketId, params.groupId))),
);

/** POST /tickets/:ticketId/flow-groups/:groupId/skip */
export const ticketFlowGroupSkip = controller(api.tickets.actions.flowGroupSkip, { checks: aclAndTicketsWrite }, async ({ params, user }) =>
  settleFlowGroup(() => skipFlowGroup(tickets.flowGroupAction(user, params.ticketId, params.groupId))),
);

// ─── Attachments ─────────────────────────────────────────────────────────────

/** POST /tickets/:ticketId/attachments/from-conversation */
export const ticketAttachmentsFromConversation = controller(
  api.tickets.actions.attachmentsFromConversation,
  { checks: acl, invalidRequest },
  async ({ params, body, user }) => tickets.transferConversationAttachments(user, params.ticketId, body),
);

// ─── Merge ───────────────────────────────────────────────────────────────────

/** POST /tickets/:ticketId/merge. A body that is not an object reads as having no `targetTicketId`. */
export const ticketMerge = controller(
  api.tickets.actions.merge,
  { checks: acl, invalidRequest: () => new ContractError(400, { error: 'targetTicketId is required' }) },
  async ({ params, body, user }) => tickets.mergeTickets(user, params.ticketId, body),
);

/** POST /tickets/:ticketId/unmerge */
export const ticketUnmerge = controller(api.tickets.actions.unmerge, { checks: acl }, async ({ params, user }) =>
  tickets.unmergeTickets(user, params.ticketId),
);
