import type { DbCall } from '@/database/db';
import { isSocketRecording } from '@/database/repositories/callRepository';
import { noteTakerWebhookController } from '@/controllers/noteTakerWebhookController';
import { runWithScopeParent } from '@/services/scopeContext';
import { logger } from '@/utils/logger';

// The relay's heartbeat is every minute (HEARTBEAT_EVERY_MS in routes/scribeStream.ts).
const STALE_MS = 5 * 60 * 1000;

/** A recording on the backend's socket whose relay was alive a moment ago. */
export const isLiveSocketRecording = (call: DbCall): boolean =>
  isSocketRecording(call) && Date.now() - call.lastActivityAt.getTime() < STALE_MS;

/**
 * A recording on the backend's socket has no LiveKit room to look up: its relay's heartbeat says
 * whether it is alive. Ends those whose pod died before it could, at their last heartbeat, and
 * returns the other calls, which do have a room.
 */
export async function settleSocketRecordings(activeCalls: DbCall[]): Promise<DbCall[]> {
  for (const call of activeCalls.filter(isSocketRecording)) {
    if (isLiveSocketRecording(call)) continue;
    logger.warn(`[${call.externalId}] abandoned_socket_recording_ended | last_activity=${call.lastActivityAt.toISOString()}`);
    await runWithScopeParent({ kind: 'call', id: call.externalId }, () =>
      noteTakerWebhookController.finishRecording(call.externalId, call.lastActivityAt));
  }
  return activeCalls.filter(call => !isSocketRecording(call));
}
