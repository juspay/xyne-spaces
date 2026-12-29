export type IndexJobType = 'feed' | 'update' | 'delete';

/**
 * What travels from the backend's queue to the orchestrator: which document to (re)index, never its content.
 * The orchestrator reads the document itself when it processes the job, so the latest state is always indexed.
 */
export interface IndexJob {
  /** Vespa schema, e.g. 'message', 'ticket', 'file'. */
  schema: string;
  jobType: IndexJobType;
  docId: string;
  workspaceId: string;
  orgId?: string;
  /** For schemas shared by several apps, e.g. a 'file' from collections or from a chat attachment. */
  app?: string;
  /** 'update' only: write just these fields. */
  fields?: string[];
  /** 'update' only: create the document if it is missing. */
  create?: boolean;
  /** 'file' only: index the metadata now, the content in a later job. */
  nameOnly?: boolean;
  /** Lower runs first, as in the backend's queue: delete = 1, KB = 2, default = 5. */
  priority: number;
  /** True when the job came from the backend's backfill queues rather than its live ones. */
  backfill?: boolean;
  /**
   * Jobs that share a key while waiting collapse into the first one. Only for jobs that carry no data of their own and
   * re-read everything when they run (e.g. syncing a thread), so the dropped ones lose nothing.
   */
  dedupeKey?: string;
  /** The scope token of the work that queued the job; the job runs with it, so every call it makes carries it. */
  scope?: string;
}

/** A database row, or a Vespa document or query, as plain field -> value. */
export type DocFields = Record<string, unknown>;

/**
 * Each lane is its own queue, so slow work never waits in front of fast work: live apart from backfill, files apart
 * from other documents, plus 'ocr' for the pieces of scanned files.
 */
export type Lane = 'live' | 'live-files' | 'backfill' | 'backfill-files' | 'ocr';

/** One document write sent to the orchestrator: the document's Vespa fields, already shaped and protected. */
export interface WriteItem {
  op: 'put' | 'update' | 'delete';
  schema: string;
  docId: string;
  /** The workspace the document is written under, so the encryption gateway need not read Vespa to find it. */
  workspaceId?: string;
  /** put: the whole document; update: only the fields to assign. */
  fields?: DocFields;
  /** update only: create the document if it is missing. */
  create?: boolean;
  /** delete of a Brain document: whose it is. */
  ownerId?: string;
  /** The scope token of the work that sent the item, passed on with every call the item's write makes. */
  scope?: string;
}

/**
 * A job whose row the worker read from the database, sent for the orchestrator to build: shape (the encryption
 * service, storage), protect, write. `row` is what the job's fetcher read, encoded by the host for the wire.
 */
export interface BuildItem {
  op: 'build';
  schema: string;
  docId: string;
  job: IndexJob;
  row: unknown;
  /** The scope token of the work that sent the item, passed on with every call the item's build makes. */
  scope?: string;
}

export type IndexItem = WriteItem | BuildItem;

/** What the orchestrator answers for one item. `error` names the problem, never a field's value. */
export interface IndexItemResult {
  ok: boolean;
  error?: string;
}
