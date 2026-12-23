import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── DLP backfill (/admin/dlp-backfill). DLP admins. ─────────────────────────────────────────
// Queues a PII scan for rows of the caller's workspace that were written before DLP was turned
// on, or scans rows again after the detection rules changed. It only reads row ids and adds jobs
// to the dlp-scan queue; the DLP worker does the scans. A workspace is too large for one request,
// so `run` starts a background run and `status` reports it.

const entityType = z.enum(['message', 'ticket', 'ticket_title', 'email', 'email_subject', 'form_value', 'ticket_activity']);

/** A run as it is recorded: what it covers and how far it has got. Counts and ids only. */
const run = z.object({
  runId: z.string(),
  state: z.enum(['running', 'done', 'failed']),
  /** true: rows are only counted, nothing is queued. */
  dryRun: z.boolean(),
  entityTypes: z.array(entityType),
  /** The entity type being walked now; null when the run is over. */
  current: entityType.nullable(),
  from: z.string(),
  to: z.string(),
  rescanBefore: z.string().nullable(),
  /** Rows picked so far per entity type: queued, or (dry run) that would be queued. */
  picked: z.record(z.string(), z.number()),
  startedBy: z.string(),
  startedAt: z.string(),
  updatedAt: z.string(),
});

/** `/admin/dlp-backfill`. Key order is the mount order. */
export const dlpBackfill = route('/dlp-backfill', {
  /** The last run of the caller's workspace, and the scan states its rows are in now. */
  status: {
    method: 'GET',
    path: '/status',
    response: z.object({
      success: z.literal(true),
      workspaceId: z.string(),
      /** The workspace's dlp.mode. In `audit` the scans only count. */
      mode: z.enum(['off', 'audit', 'enforce']),
      run: run.nullable(),
      /** Rows per entity type and scan status (CLEAN, TOKENIZED, FAILED, …). */
      states: z.record(z.string(), z.record(z.string(), z.number())),
      failed: z.number(),
    }),
  },
  /**
   * Starts a run. `dryRun` defaults to true (count only). `rescanBefore`: also pick rows whose
   * last scan is older than this time (pass the time new detection rules were deployed).
   * 409 while a run is going, unless `restart` is true.
   */
  run: {
    method: 'POST',
    path: '/run',
    body: z.object({
      dryRun: z.boolean().default(true),
      entityType: entityType.optional(),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
      rescanBefore: z.string().datetime().optional(),
      restart: z.boolean().default(false),
    }),
    response: z.object({ success: z.literal(true), workspaceId: z.string(), run }),
  },
});
