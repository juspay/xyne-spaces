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

  try {
    // The tag-generation worker calls this with no tenant scope: the reads run in the email's own workspace, and both
    // jobs carry it.
    const targets = await findDeskEmailRefeedTargets(sourceId);
    const workspace = targets ? { workspaceId: targets.workspaceId } : {};
    await vespaQueue.addJob({ schema: mailSchema, jobType: 'feed', docId: sourceId, ...workspace });
    if (targets?.ticketId) {
      await vespaQueue.addJob({ schema: ticketSchema, jobType: 'feed', docId: targets.ticketId, ...workspace });
    }
  } catch (error) {
    logger.error('[TAG][VESPA] Failed to enqueue re-feed:', error);
  }
}
