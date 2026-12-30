import { api } from '@xyne/spec';
import type { z } from 'zod';
import { trackKanbanCounts } from '@/controllers/kanbanTicketController';
import { ContractError, controller } from '@/framework/api';
import { routeAcl } from '@/framework/dashboardAccess';
import { getKanbanCounts } from '@/services/tickets/kanbanCountsService';
import { logger } from '@/utils/logger';

// ─── The dashboard's Kanban board counts (/tickets/kanban/...) ──────────────────
// The same logic as Claw's twins (api/tickets/claw), with the dashboard login and, as mounted
// under /api/tickets, the route ACL (aclMiddleware.checkAccess).

const acl = { acl: routeAcl() };

/** A bad body with the zod issues, as KanbanTicketController answered it. */
const invalidRequest = (issues: z.core.$ZodIssue[]) => new ContractError(400, { error: 'Invalid request body', details: issues });

const COUNTS_FAILED = { error: 'Failed to fetch Kanban counts' };

/** POST /tickets/kanban/counts: counts per column for the active view, filters and grouping. */
export const kanbanCounts = controller(api.tickets.kanban.counts, { checks: acl, invalidRequest, rateLimit: 'kanbanCounts' }, async ({ body, user }) => {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    return await getKanbanCounts({ ...body, workspaceId, currentUserId: user?.id });
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[KanbanTicketController] Failed to fetch Kanban counts:', error);
    throw new ContractError(500, COUNTS_FAILED);
  }
});

/** POST /tickets/kanban/track-counts: the same counts over the tickets one SDLC track holds. */
export const kanbanTrackCounts = controller(api.tickets.kanban.trackCounts, { checks: acl, invalidRequest }, async ({ body, user }) => {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    return await trackKanbanCounts(workspaceId, user?.id, body);
  } catch (error) {
    logger.error('[KanbanTicketController] Failed to fetch track Kanban counts:', error);
    throw new ContractError(500, COUNTS_FAILED);
  }
});
