import type { IndexJob } from '@xyne/orchestrator';
import { db } from '@/database/client';
import { transformUserToVespa } from '@/services/vespaTransformers';
import type { Prebuilt } from './documentBuild';

/**
 * A user's Vespa document, read and built as the Vespa worker does (transformUserToVespa); no column it indexes is
 * encrypted. It sets no personalization weights, so the update the job is written as (with create) keeps the ones stored.
 */
export async function fetchUser(job: IndexJob): Promise<Prebuilt | null> {
  const user = await db.user.findUnique({ where: { id: job.docId } });
  if (!user) {
    return null;
  }
  return { doc: { ...transformUserToVespa(user) } };
}
