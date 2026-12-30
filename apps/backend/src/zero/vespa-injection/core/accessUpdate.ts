import type { VespaJob } from './types';

/** The fields of a file's Vespa document that say who may find it, besides its owner. */
export const ACCESS_FIELDS = ['permissions', 'isPrivate'] as const;

/** An update of who may find a document and nothing else: no content is read, extracted or embedded for it. */
export function isAccessUpdate(job: Pick<VespaJob, 'jobType' | 'fields'>): boolean {
  if (job.jobType !== 'update' || !job.fields?.length) {
    return false;
  }
  return job.fields.every(field => (ACCESS_FIELDS as readonly string[]).includes(field));
}
