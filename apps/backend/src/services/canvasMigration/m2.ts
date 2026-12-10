import { createHash } from 'crypto';
import pLimit from 'p-limit';
import type { CanvasBlob } from '@xyne/shared/crypto/canvasBlob';
import { isCanvasVersionV2 } from '@xyne/shared/crypto/canvasBlob';
import { asSystem, inWorkspace } from '@/bypassAcl/base';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { SYSTEM_USER_ID } from '@/database/tenant/context';
import { getCanvasVersion, hasCanvasVersion, putCanvasVersion } from '@/services/canvasVersionStore';
import { redisService } from '@/services/redisService';
import { getStorageService } from '@/services/storage';

export const CANVAS_MIGRATION_STOP_KEY = 'canvas-migration:stop';

type VersionRow = { id: string; canvasId: string; workspaceId: string; content: unknown };
type Page = { batchSize: number; cursor: string | null };

async function readPage({ batchSize, cursor }: Page) {
  const page = await db.canvasVersion.findMany({ where: cursor ? { id: { gt: cursor } } : {}, select: { id: true }, orderBy: { id: 'asc' }, take: batchSize });
  // no DB FK: rows of a canvas deleted before versions were deleted with it remain, and are only counted
  const rows: VersionRow[] = await db.canvasVersion.findMany({
    where: { id: { in: page.map(r => r.id) }, canvas: { is: {} } },
    select: { id: true, canvasId: true, workspaceId: true, content: true },
    orderBy: { id: 'asc' },
  });
  return { rows, scanned: page.length, orphanRows: page.length - rows.length, lastId: page.at(-1)?.id ?? cursor };
}

// SafeStorageService seals and opens under the workspace storage key, so each item runs in its workspace.
const inVersionWorkspace = <T>(row: VersionRow, fn: () => Promise<T>) =>
  inWorkspace(['CanvasVersion'], 'canvas migration M2: one version object', { userId: SYSTEM_USER_ID, workspaceId: row.workspaceId, auditUserId: null }, fn);

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// jsonb does not keep key order. The blob is flat, so sorting the top-level keys is enough.
const sha = (blob: unknown) =>
  createHash('sha256').update(JSON.stringify(blob, Object.keys(blob as object).sort())).digest('hex');

/** Copies each v2 version row with no object to `{canvasId}/{versionId}.json`. Idempotent: present objects are skipped. */
export function backfillM2(opts: Page & { dryRun: boolean; concurrency: number }) {
  return asSystem(['CanvasVersion', 'Canvas'], 'canvas migration M2 spans every workspace', async () => {
    const { rows, scanned, orphanRows, lastId } = await readPage(opts);
    const limit = pLimit(opts.concurrency);
    let copied = 0;
    let present = 0;
    let notV2 = 0;
    let stopped = false;
    const failures: Array<{ versionId: string; error: string }> = [];

    await Promise.all(rows.map(row => limit(async () => {
      if (stopped || (stopped = await redisService.exists(CANVAS_MIGRATION_STOP_KEY))) return;
      if (!isCanvasVersionV2(row.content)) { notV2++; return; }
      try {
        await inVersionWorkspace(row, async () => {
          if (await hasCanvasVersion(row.canvasId, row.id)) { present++; return; }
          if (!opts.dryRun) await putCanvasVersion(row.canvasId, row.id, row.content as CanvasBlob);
          copied++;
        });
      } catch (e) {
        failures.push({ versionId: row.id, error: errorText(e) });
      }
    })));

    // a stopped batch is re-run from its start: present objects are skipped.
    const nextCursor = stopped ? opts.cursor : lastId;
    return { dryRun: opts.dryRun, scanned, copied, present, notV2, orphanRows, failures, stopped, nextCursor, done: !stopped && scanned < opts.batchSize };
  });
}

/** Compares the row JSON with the object after layer 2 is removed. Read-only. */
export function verifyM2(opts: Page) {
  return asSystem(['CanvasVersion', 'Canvas'], 'canvas migration M2 spans every workspace', async () => {
    const { rows, scanned, orphanRows, lastId } = await readPage(opts);
    let matched = 0;
    let notV2 = 0;
    const missing: string[] = [];
    const mismatches: string[] = [];
    const failures: Array<{ versionId: string; error: string }> = [];

    for (const row of rows) {
      if (!isCanvasVersionV2(row.content)) { notV2++; continue; }
      try {
        const object = await inVersionWorkspace(row, () => getCanvasVersion(row.canvasId, row.id));
        if (!object) missing.push(row.id);
        else if (sha(object) !== sha(row.content)) mismatches.push(row.id);
        else matched++;
      } catch (e) {
        failures.push({ versionId: row.id, error: errorText(e) });
      }
    }
    return { scanned, matched, notV2, orphanRows, missing, mismatches, failures, nextCursor: lastId, done: scanned < opts.batchSize };
  });
}

/** Totals from the DB and one bucket listing. Mismatches come from verify. */
export function statusM2() {
  return asSystem(['CanvasVersion', 'Canvas'], 'canvas migration M2 spans every workspace', async () => {
    const bucket = config.gcs.canvasVersionsBucketName;
    // an empty name would list the default bucket
    if (!bucket) throw new Error('GCS_CANVAS_VERSIONS_BUCKET_NAME is not set');
    const [total, orphanRows, v2Rows, objects] = await Promise.all([
      db.canvasVersion.count(),
      db.canvasVersion.count({ where: { canvas: { isNot: {} } } }),
      db.canvasVersion.findMany({ where: { content: { path: ['v'], equals: 2 }, canvas: { is: {} } }, select: { id: true } }),
      getStorageService(bucket).listFiles(''),
    ]);
    const objectIds = new Set(objects.map(f => f.name.slice(f.name.indexOf('/') + 1, -'.json'.length)));
    const withObject = v2Rows.filter(r => objectIds.has(r.id)).length;
    return { total, v2: v2Rows.length, notV2: total - orphanRows - v2Rows.length, orphanRows, withObject, missing: v2Rows.length - withObject, objects: objects.length };
  });
}
