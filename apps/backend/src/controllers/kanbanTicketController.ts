import { type api, SDLC_CONTAINMENT_RELATION } from '@xyne/shared';
import type { z } from 'zod';
import { db } from '@/database/client';
import { getKanbanCounts } from '@/services/tickets/kanbanCountsService';

// A track's tickets span boards, so the track is their scope, not a board or a project.
type TrackKanbanCountsBody = z.infer<typeof api.tickets.claw.kanbanTrackCounts.body>;

/**
 * The Kanban counts over the tickets one SDLC track holds (the typed
 * POST /tickets/kanban/track-counts and its Claw twin).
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
