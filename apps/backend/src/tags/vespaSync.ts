import { vespaQueue } from '@/queues/vespaQueue';
import { mailSchema, ticketSchema } from '@/vespa/src/types';
import { findDeskEmailRefeedTargets } from '@/bypassAcl/emailReadServices';
import { queueRecordingTranscriptRefresh } from '@/services/callVespaQueue';
import { CALL_TAG_SOURCE_TYPE } from '@/services/callLabelService';
import { logger } from '@/utils/logger';
import { DESK_EMAIL_SOURCE_TYPE } from './deskEmail';

/**
 * Re-feed an email + its ticket to Vespa so `generatedTags` reflects the Tag table.
 * Fire-and-forget: callers use `void enqueueTagVespaRefeed(...)`.
 */
export async function enqueueTagVespaRefeed(sourceType: string, sourceId: string): Promise<void> {
  // A recording's transcript doc carries its confirmed label slugs, so confirming, renaming
  // or deleting one of its Tags refreshes them. sourceId is the Call id (the doc id).
  if (sourceType === CALL_TAG_SOURCE_TYPE) {
    await queueRecordingTranscriptRefresh({ id: sourceId }, ['labels']);
    return;
  }
  if (sourceType !== DESK_EMAIL_SOURCE_TYPE) return;

  // The workspace and ticket, read in the caller's scope or, from the tag-generation worker (no tenant scope), in the
  // email's own workspace. A failed lookup still re-feeds the email (its job then takes its row's workspace).
  let targets: Awaited<ReturnType<typeof findDeskEmailRefeedTargets>> = null;
  try {
    targets = await findDeskEmailRefeedTargets(sourceId);
  } catch (error) {
    logger.error('[TAG][VESPA] Failed to find the ticket to re-feed:', error);
  }
  try {
    const workspace = targets ? { workspaceId: targets.workspaceId } : {};
    await vespaQueue.addJob({ schema: mailSchema, jobType: 'feed', docId: sourceId, ...workspace });
    if (targets?.ticketId) {
      await vespaQueue.addJob({ schema: ticketSchema, jobType: 'feed', docId: targets.ticketId, ...workspace });
    }
  } catch (error) {
    logger.error('[TAG][VESPA] Failed to enqueue re-feed:', error);
  }
}
