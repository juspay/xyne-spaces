import { CallStatus } from '@xyne/shared';
import type { DbCall } from '@/database/db';
import { repositories } from '@/database/repositories';
import { livekitService, LIVEKIT_ROOM_MAX_PARTICIPANTS } from '@/services/liveKitService';
import { logger } from '@/utils/logger';

/**
 * Creates the LiveKit room of a call whose room does not exist (not started yet, or closed since) and sends
 * the transcription agent to it. The agent is chosen from the call's creator, not from who joins, so it does
 * not depend on who joins first.
 */
export async function openCallRoom(call: DbCall): Promise<void> {
  const room = call.externalId;
  const agentName = await livekitService.resolveAgentNameForUser(call.createdByUserId, { roomName: room });

  await livekitService.createRoom({
    name: room,
    maxParticipants: LIVEKIT_ROOM_MAX_PARTICIPANTS,
    emptyTimeout: 120,
    metadata: JSON.stringify({
      channelId: call.channelId,
      createdBy: call.createdByUserId,
      ...(call.status === CallStatus.SCHEDULED && { scheduledCallId: call.id }),
      ...(agentName && { agentName }),
    }),
  });

  if (!agentName) {
    logger.error(`[${room}] transcription_agent_dispatch_skipped | reason=no_active_agent_name_configured`);
    return;
  }
  const dispatch = await livekitService.dispatchTranscriptionAgentForCall(room, agentName);
  await repositories.calls.update(call.id, {
    metadata: {
      ...(call.metadata as Record<string, unknown> ?? {}),
      agentName,
      ...(dispatch?.dispatchId && { dispatchId: dispatch.dispatchId }),
      dispatchStatus: dispatch ? 'dispatched' : 'failed',
    },
  });
}
