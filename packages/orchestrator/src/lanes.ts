import type { IndexJob, Lane } from './types.js';

const FILE_SCHEMA = 'file';

/**
 * The lane a job waits in. Files are apart from other documents because one large file can take minutes, and
 * backfill is apart from live so a bulk re-index never delays a live message or upload. The 'ocr' lane only holds
 * the piece jobs the file flow creates, so no incoming job goes there.
 */
export function laneFor(job: IndexJob): Lane {
  const source = job.backfill ? 'backfill' : 'live';
  if (job.schema === FILE_SCHEMA) {
    return `${source}-files`;
  }
  return source;
}

/** The BullMQ queue behind a lane; jobs are added and processed under the same name. */
export function laneQueueName(lane: Lane): string {
  return `index-${lane}`;
}
