import type { IndexJob } from '@xyne/orchestrator';
import { db } from '@/database/client';
import { transformUserToVespa } from '@/services/vespaTransformers';

/** The row fetchUser reads for an existing user. */
export type UserRow = { user: NonNullable<Awaited<ReturnType<typeof db.user.findUnique>>> };

/** A user's row, as the Vespa worker reads it. No column the user document indexes is encrypted. */
export async function fetchUser(job: IndexJob): Promise<UserRow | null> {
  const user = await db.user.findUnique({ where: { id: job.docId } });
  if (!user) {
    return null;
  }
  return { user };
}

/**
 * The user's Vespa document, built by today's transformUserToVespa. It sets no personalization weights, so the update
 * the job is written as (with create) keeps the ones stored.
 */
export function buildUserDoc(row: UserRow) {
  return { ...transformUserToVespa(row.user) };
}
