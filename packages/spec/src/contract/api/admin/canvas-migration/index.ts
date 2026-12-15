import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── Canvas content migration (/admin/canvas-migration). TICKET-MIGRATION admins. ──

const failures = z.array(z.object({ versionId: z.string(), error: z.string() }));
/** Only the canvases these users created (`Canvas.createdBy`), 1..100 ids. Without it: every canvas. A query gives `a,b` or a repeated key. */
const userIds = z.preprocess(v => (typeof v === 'string' ? v.split(',') : v), z.array(z.string().min(1)).min(1).max(100)).optional();
const canvasIds = z.array(z.string().min(1)).min(1).max(100).optional();
const dryRun = z.boolean().default(true);
const cursor = z.string().nullable().default(null);
const int = (min: number, max: number, fallback: number) => z.number().int().min(min).max(max).default(fallback);
const m2Page = { batchSize: int(1, 1000, 100), cursor, userIds };

/** `/admin/canvas-migration`: M2 copies version blobs to GCS; the sweep deletes orphan objects. Key order is the mount order. */
export const canvasMigration = route('/canvas-migration', {
  /** M1, body `{ dryRun?: true, batchSize?: 50, cursor?, concurrency?: 1, userIds? }`: one page of canvases; pass `nextCursor` back. */
  m1Run: {
    method: 'POST',
    path: '/m1/run',
    body: z.object({ dryRun, batchSize: int(1, 500, 50), cursor, concurrency: int(1, 10, 1), userIds }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      processed: z.number(),
      skipped: z.number(),
      /** edited in the last 15 min and passed by the cursor: rerun them later */
      skippedIds: z.array(z.string()),
      clean: z.number(),
      byState: z.record(z.string(), z.number()),
      failures: z.array(z.object({ canvasId: z.string(), step: z.string(), error: z.string() })),
      /** migrated; others edited after our write, so our write was checked on its own state */
      verifiedWithConcurrentEdits: z.array(z.string()),
      stopped: z.boolean(),
      nextCursor: z.string().nullable(),
      done: z.boolean(),
    }),
  },
  /** M1 work left by SQL (L6 needs y-sweet: a dryRun run counts it). */
  status: {
    method: 'GET',
    path: '/status',
    query: z.object({ userIds }),
    response: z.object({
      success: z.literal(true),
      canvases: z.number(),
      left: z.object({ L1: z.number(), L2: z.number(), L3: z.number(), L4: z.number(), L5: z.number() }),
      markers: z.number(),
      stopped: z.boolean(),
    }),
  },
  /**
   * Body `{ canvasIds | userIds, dryRun?: true, cursor?, limit?: 50 }`: writes the M1 backup back. A canvas edited since keeps its
   * content and gets only its versions back, listed in `conflicts`. userIds: one page of their canvases, pass `nextCursor` back.
   */
  restore: {
    method: 'POST',
    path: '/restore',
    body: z.object({ canvasIds, userIds, cursor, limit: int(1, 100, 50), dryRun })
      .refine(o => !o.canvasIds !== !o.userIds, { message: 'Give either canvasIds or userIds' }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      restored: z.array(z.string()),
      conflicts: z.array(z.string()),
      noBackup: z.array(z.string()),
      failures: z.array(z.object({ canvasId: z.string(), error: z.string() })),
      nextCursor: z.string().nullable(),
      done: z.boolean(),
    }),
  },
  /** Sets `canvas-migration:stop`: every run stops before its next item. */
  stop: { method: 'POST', path: '/stop', response: z.object({ success: z.literal(true), stopped: z.boolean() }) },
  resume: { method: 'POST', path: '/resume', response: z.object({ success: z.literal(true), stopped: z.boolean() }) },
  /** Body `{ dryRun?: true, batchSize?: 100, cursor?, concurrency?: 1, userIds? }`: one page of versions; pass `nextCursor` back. */
  m2Backfill: {
    method: 'POST',
    path: '/m2/backfill',
    body: z.object({ ...m2Page, dryRun, concurrency: int(1, 20, 1) }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      scanned: z.number(),
      copied: z.number(),
      present: z.number(),
      plain: z.number(),
      orphanRows: z.number(),
      failures,
      stopped: z.boolean(),
      nextCursor: z.string().nullable(),
      done: z.boolean(),
    }),
  },
  /** Read-only: sha256 of the row JSON against its object. */
  m2Verify: {
    method: 'POST',
    path: '/m2/verify',
    /** Read-only: `dryRun` is accepted and ignored. */
    body: z.object({ ...m2Page, dryRun: z.boolean().optional() }),
    response: z.object({
      success: z.literal(true),
      scanned: z.number(),
      matched: z.number(),
      plain: z.number(),
      orphanRows: z.number(),
      missing: z.array(z.string()),
      mismatches: z.array(z.string()),
      failures,
      nextCursor: z.string().nullable(),
      done: z.boolean(),
    }),
  },
  m2Status: {
    method: 'GET',
    path: '/m2/status',
    /** With `userIds`, `orphanRows` is 0 and `objects` is still the whole bucket. */
    query: z.object({ userIds }),
    response: z.object({
      success: z.literal(true),
      total: z.number(),
      sealed: z.number(),
      plain: z.number(),
      /** version rows whose canvas is gone; not in `missing` */
      orphanRows: z.number(),
      withObject: z.number(),
      missing: z.number(),
      objects: z.number(),
    }),
  },
  /** Body `{ dryRun?: true }`. Skips objects younger than an hour. */
  sweep: {
    method: 'POST',
    path: '/sweep',
    body: z.object({ dryRun }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      scanned: z.number(),
      orphanObjects: z.number(),
      orphanCanvases: z.array(z.string()),
      failed: z.number(),
    }),
  },
  /**
   * Body `{ dryRun?: true, cursor?, limit?: 200, canvasIds? }`: one page of canvases. Fixes store keys recorded wrong on 2026-12-01
   * (the doc's object names another key). The dry run only counts docs whose object names a key.
   */
  docKeyRepair: {
    method: 'POST',
    path: '/doc-key-repair',
    body: z.object({ dryRun, cursor, limit: int(1, 500, 200), canvasIds }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      docs: z.number(),
      withKeySha256: z.number(),
      alreadyCorrect: z.number(),
      repaired: z.array(z.string()),
      failed: z.array(z.object({ docId: z.string(), error: z.string() })),
      nextCursor: z.string().nullable(),
      done: z.boolean(),
    }),
  },
});
