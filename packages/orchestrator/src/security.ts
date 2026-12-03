import type { DocFields, IndexJob } from './types.js';

/**
 * The steps that differ between a plain and an encrypted deployment. The pipeline calls them in order:
 * fetch row -> shape -> protect -> write to Vespa; search calls rewriteQuery before querying Vespa.
 */
export interface IndexSecurity {
  /** A database row -> the document's Vespa fields (text, mentions, links, ...). */
  shape(job: IndexJob, row: DocFields): Promise<DocFields>;
  /** The shaped document -> what is written to Vespa. */
  protect(job: IndexJob, doc: DocFields): Promise<DocFields>;
  /** A search request -> the request sent to Vespa. */
  rewriteQuery(request: DocFields): Promise<DocFields>;
}

/** Builds a schema's Vespa fields from its database row. Pure: no database, no network. */
export type Shaper = (row: DocFields, job: IndexJob) => DocFields | Promise<DocFields>;

/** For deployments without encryption: shapes in-process, and writes and queries Vespa as is. */
export function plainIndexSecurity(shapers: Record<string, Shaper>): IndexSecurity {
  return {
    async shape(job, row) {
      const shaper = shapers[job.schema];
      if (!shaper) throw new Error(`No shaper for schema '${job.schema}'`);
      return shaper(row, job);
    },
    async protect(_job, doc) {
      return doc;
    },
    async rewriteQuery(request) {
      return request;
    },
  };
}
