import type { IndexSecurity } from './security.js';
import type { DocFields, IndexJob } from './types.js';

/**
 * Reads a schema's row from the database: only the reading, no shaping. Null when the row does not exist,
 * 'deleted' when it exists but is soft-deleted, so the document is removed from Vespa rather than indexed.
 */
export type Fetcher = (job: IndexJob) => Promise<DocFields | null | 'deleted'>;

export interface VespaWriter {
  /** A feed writes the whole document; an update with fields writes only those. `row` is what the fetcher read. */
  write(job: IndexJob, doc: DocFields, row: DocFields): Promise<void>;
  delete(job: IndexJob): Promise<void>;
}

/** Runs a job kind that is not one row in, one document out (e.g. syncing a whole thread), in place of the pipeline. */
export type Handler = (job: IndexJob) => Promise<void>;

/** The jobs to run after a document is written, e.g. syncing its thread. Read from the row the job just used. */
export type FollowUps = (job: IndexJob, row: DocFields) => Promise<IndexJob[]>;

/**
 * Turns a fetched row into the written document: in process (buildDocument), or by sending the row to the orchestrator
 * in the indexing network, which runs buildDocument there. Resolves once the document is written.
 */
export type Builder = (job: IndexJob, row: DocFields) => Promise<void>;

export interface BuildDeps {
  security: IndexSecurity;
  vespa: VespaWriter;
}

export interface PipelineDeps {
  fetchers: Record<string, Fetcher>;
  build: Builder;
  /** Removes a document from Vespa. */
  remove: (job: IndexJob) => Promise<void>;
  /** For schemas whose rows show indexing progress, e.g. a collection item's ingestion status. */
  onStatus?: (job: IndexJob, status: 'PROCESSING' | 'COMPLETED' | 'FAILED') => Promise<void>;
  handlers?: Record<string, Handler>;
  followUps?: Record<string, FollowUps>;
  /** Where follow-up jobs go; startOrchestrator wires it to the intake. */
  enqueue?: (job: IndexJob) => Promise<unknown>;
}

/** Thrown when the row is missing, so the job is retried: it may have run before the row's transaction committed. */
export class DocNotFoundError extends Error {}

/**
 * One job: read the row, build the document from it (shape, protect, write to Vespa), then enqueue its follow-ups.
 * Deletes go straight to Vespa; job kinds with a handler run that instead.
 */
export async function processJob(job: IndexJob, deps: PipelineDeps): Promise<void> {
  const handler = deps.handlers?.[job.schema];
  if (handler) {
    return handler(job);
  }
  if (job.jobType === 'delete') {
    return deps.remove(job);
  }

  const fetch = deps.fetchers[job.schema];
  if (!fetch) {
    throw new Error(`No fetcher for schema '${job.schema}'`);
  }
  const row = await fetch(job);
  if (!row) {
    throw new DocNotFoundError(`${job.schema}/${job.docId} not found`);
  }
  if (row === 'deleted') {
    return deps.remove(job);
  }

  await deps.onStatus?.(job, 'PROCESSING');
  await deps.build(job, row);
  await deps.onStatus?.(job, 'COMPLETED');

  await enqueueFollowUps(job, row, deps);
}

/** A fetched row -> its document, shaped, protected and written to Vespa. Reads no database. */
export async function buildDocument(job: IndexJob, row: DocFields, deps: BuildDeps): Promise<void> {
  const shaped = await deps.security.shape(job, row);
  const doc = fieldsToWrite(job, shaped);
  const protectedDoc = await deps.security.protect(job, doc);
  await deps.vespa.write(job, protectedDoc, row);
}

/** A field update builds the whole document the way a feed would, then keeps only the requested fields. */
function fieldsToWrite(job: IndexJob, shaped: DocFields): DocFields {
  const isFieldUpdate = job.jobType === 'update' && Boolean(job.fields?.length);
  if (!isFieldUpdate) {
    return shaped;
  }
  return pick(shaped, job.fields!);
}

async function enqueueFollowUps(job: IndexJob, row: DocFields, deps: PipelineDeps): Promise<void> {
  const followUps = deps.followUps?.[job.schema];
  if (!followUps || !deps.enqueue) {
    return;
  }
  const nextJobs = await followUps(job, row);
  for (const next of nextJobs) {
    await deps.enqueue(next);
  }
}

function pick(doc: DocFields, fields: string[]): DocFields {
  const picked: DocFields = {};
  for (const field of fields) {
    if (field in doc) {
      picked[field] = doc[field];
    }
  }
  return picked;
}
