import { SDLC_CONTAINMENT_RELATION } from '@xyne/shared';
import { api } from '@xyne/spec';
import type { z } from 'zod';
import { db } from '@/database/client';
import { getKanbanCounts } from '@/services/tickets/kanbanCountsService';

// A track's tickets span boards, so the track is their scope, not a board or a project.
const trackKanbanCountsBodySchema = api.tickets.claw.kanbanTrackCounts.body;

type TrackKanbanCountsBody = z.infer<typeof trackKanbanCountsBodySchema>;

/**
 * The counts over the tickets one SDLC track holds (the typed POST /tickets/kanban/track-counts
 * and POST /tickets/claw/kanban/track-counts).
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
