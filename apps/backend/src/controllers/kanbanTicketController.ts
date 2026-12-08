import { Request, Response } from 'express';
import { SDLC_CONTAINMENT_RELATION } from '@xyne/shared';
import { api } from '@xyne/spec';
import { z } from 'zod';
import { db } from '@/database/client';
import { getKanbanCounts } from '@/services/tickets/kanbanCountsService';
import { logger } from '@/utils/logger';

// The bodies are the Claw routes' contracts (POST /tickets/claw/kanban/counts and
// /kanban/track-counts), which take the same filters.
const kanbanCountsBodySchema = api.tickets.claw.kanbanCounts.body;

// A track's tickets span boards, so the track is their scope, not a board or a project.
const trackKanbanCountsBodySchema = api.tickets.claw.kanbanTrackCounts.body;

type TrackKanbanCountsBody = z.infer<typeof trackKanbanCountsBodySchema>;

/**
 * The counts over the tickets one SDLC track holds (getTrackCounts, and the typed
 * POST /tickets/claw/kanban/track-counts).
 */
export async function trackKanbanCounts(
  workspaceId: string,
  currentUserId: string | undefined,
  { channelId, trackId, ...body }: TrackKanbanCountsBody,
) {
  const edges = await db.sdlcEntityLink.findMany({
    where: {
      workspaceId,
      channelId,
      sourceType: 'TRACK',
      sourceId: trackId,
      targetType: 'TICKET',
      relationType: SDLC_CONTAINMENT_RELATION,
    },
    select: { targetId: true },
  });
  return getKanbanCounts(
    { ...body, viewMode: 'board', workspaceId, currentUserId },
    { id: { in: edges.map(edge => edge.targetId) } },
  );
}

export class KanbanTicketController {
  getCounts = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.user?.workspaceId;
      if (!workspaceId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const body = kanbanCountsBodySchema.parse(req.body);
      const counts = await getKanbanCounts({
        ...body,
        workspaceId,
        currentUserId: req.user?.id,
      });

      res.json(counts);
    } catch (error) {
      logger.error('[KanbanTicketController] Failed to fetch Kanban counts:', error);
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: 'Invalid request body', details: error.issues });
        return;
      }

      res.status(500).json({ error: 'Failed to fetch Kanban counts' });
    }
  };

  /** The same counts as getCounts, over the tickets one SDLC track holds. */
  getTrackCounts = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.user?.workspaceId;
      if (!workspaceId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const counts = await trackKanbanCounts(workspaceId, req.user?.id, trackKanbanCountsBodySchema.parse(req.body));

      res.json(counts);
    } catch (error) {
      logger.error('[KanbanTicketController] Failed to fetch track Kanban counts:', error);
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: 'Invalid request body', details: error.issues });
        return;
      }

      res.status(500).json({ error: 'Failed to fetch Kanban counts' });
    }
  };
}
