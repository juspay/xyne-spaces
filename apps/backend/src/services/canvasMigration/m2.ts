import { createHash } from 'crypto';
import pLimit from 'p-limit';
import type { CanvasBlob } from '@xyne/shared/crypto/canvasBlob';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { countCanvasVersionsM2, readCanvasVersionMigrationPage } from '@/bypassAcl/canvasMigrationServices';
import { getCanvasVersionObject, hasCanvasVersionObject, putCanvasVersionObject } from '@/bypassAcl/canvasVersionServices';
import { config } from '@/config/env';
import { redisService } from '@/services/redisService';
import { getStorageService } from '@/services/storage';

export const CANVAS_MIGRATION_STOP_KEY = 'canvas-migration:stop';

type VersionRow = { id: string; canvasId: string; workspaceId: string; content: unknown };
type Page = { batchSize: number; cursor: string | null; userIds?: string[] };

async function readPage({ batchSize, cursor, userIds }: Page) {
  const { rows, scanned, lastId } = await readCanvasVersionMigrationPage(cursor, batchSize, userIds);
  return { rows: rows as VersionRow[], scanned, orphanRows: scanned - rows.length, lastId };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// jsonb does not keep key order. The blob is flat, so sorting the top-level keys is enough.
const sha = (blob: unknown) =>
  createHash('sha256').update(JSON.stringify(blob, Object.keys(blob as object).sort())).digest('hex');

/** Copies each sealed version row with no object to `{canvasId}/{versionId}.json`. Idempotent: present objects are skipped. */
export async function backfillM2(opts: Page & { dryRun: boolean; concurrency: number }) {
  const { rows, scanned, orphanRows, lastId } = await readPage(opts);
  const limit = pLimit(opts.concurrency);
  let copied = 0;
  let present = 0;
  let plain = 0;
  let stopped = false;
  const failures: Array<{ versionId: string; error: string }> = [];

  await Promise.all(rows.map(row => limit(async () => {
    if (stopped || (stopped = await redisService.exists(CANVAS_MIGRATION_STOP_KEY))) return;
    if (!isEncryptedBlob(row.content)) { plain++; return; }
    try {
      if (await hasCanvasVersionObject(row.workspaceId, row.canvasId, row.id)) { present++; return; }
      if (!opts.dryRun) await putCanvasVersionObject(row.workspaceId, row.canvasId, row.id, row.content as CanvasBlob);
      copied++;
    } catch (e) {
      failures.push({ versionId: row.id, error: errorText(e) });
    }
  })));

  // a stopped batch is re-run from its start: present objects are skipped.
  const nextCursor = stopped ? opts.cursor : lastId;
  return { dryRun: opts.dryRun, scanned, copied, present, plain, orphanRows, failures, stopped, nextCursor, done: !stopped && scanned < opts.batchSize };
}

/** Compares the row JSON with the object after layer 2 is removed. Read-only. */
export async function verifyM2(opts: Page) {
  const { rows, scanned, orphanRows, lastId } = await readPage(opts);
  let matched = 0;
  let plain = 0;
  const missing: string[] = [];
  const mismatches: string[] = [];
  const failures: Array<{ versionId: string; error: string }> = [];

  for (const row of rows) {
    if (!isEncryptedBlob(row.content)) { plain++; continue; }
    try {
      const object = await getCanvasVersionObject(row.workspaceId, row.canvasId, row.id);
      if (!object) missing.push(row.id);
      else if (sha(object) !== sha(row.content)) mismatches.push(row.id);
      else matched++;
    } catch (e) {
      failures.push({ versionId: row.id, error: errorText(e) });
    }
  }
  return { scanned, matched, plain, orphanRows, missing, mismatches, failures, nextCursor: lastId, done: scanned < opts.batchSize };
}

/** Totals from the DB and one bucket listing (`objects` is always the whole bucket). Mismatches come from verify. */
export async function statusM2(userIds?: string[]) {
  const bucket = config.gcs.canvasVersionsBucketName;
  // an empty name would list the default bucket
  if (!bucket) throw new Error('GCS_CANVAS_VERSIONS_BUCKET_NAME is not set');
  const [{ total, orphanRows, sealedRows }, objects] = await Promise.all([countCanvasVersionsM2(userIds), getStorageService(bucket).listFiles('')]);
  const objectIds = new Set(objects.map(f => f.name.slice(f.name.indexOf('/') + 1, -'.json'.length)));
  const withObject = sealedRows.filter(r => objectIds.has(r.id)).length;
  return { total, sealed: sealedRows.length, plain: total - orphanRows - sealedRows.length, orphanRows, withObject, missing: sealedRows.length - withObject, objects: objects.length };
}
