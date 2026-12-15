import type { Prisma } from '@prisma/client';
import { canvasContentRev } from '@xyne/shared/zero/mutators';
import { isPreconditionFailed } from '@xyne/storage';
import { config } from '@/config/env';
import { DatabaseClient, db } from '@/database/client';
import { SYSTEM_USER_ID } from '@/database/tenant/context';
import { AppError } from '@/middleware/errorHandler';
import { getEncryptionProvider } from '@/services/encryption';
import { getStorageService } from '@/services/storage';
import { inWorkspace, transaction, type TableName } from './base';
import { listWorkspaceIds, resolveWorkspaceIdFromModel } from './tenantUtils';

// array_contains [] compiles to `@> '[]' AND jsonb_typeof = 'array'`: plain blocks only.
const plainBlocks = { array_contains: [] } satisfies Prisma.JsonFilter;

// no ids: every canvas
const byCreator = (userIds?: string[]) => (userIds ? { createdBy: { in: userIds } } : {}) satisfies Prisma.CanvasWhereInput;

const WALK_REASON = 'canvas migration: one workspace at a time, admin checked by the route';
const sortedWorkspaceIds = async () => (await listWorkspaceIds()).sort();

/** `fn` in every workspace's scope. Throws on any workspace: a skipped one would read as done to the status gates and the sweep. */
async function inEveryWorkspace<T>(tables: TableName[], fn: () => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (const workspaceId of await sortedWorkspaceIds()) out.push(await inWorkspace(tables, WALK_REASON, inCanvasWorkspace(workspaceId), fn));
  return out;
}

/** A migration cursor: `<workspaceId>:<last id done>`, workspaces in id order. */
export function migrationCursor(workspaceId: string, lastId: string | null): string {
  return `${workspaceId}:${lastId ?? ''}`;
}

/**
 * One page of one workspace, walking workspaces in id order; empty workspaces are passed over. `nextCursor` is null after the
 * last workspace. `read` runs in the workspace's scope with the last id done there (null: from its start).
 */
async function workspacePage<T extends { id: string }>(
  tables: TableName[],
  cursor: string | null,
  take: number,
  read: (after: string | null) => Promise<T[]>,
): Promise<{ workspaceId: string | null; rows: T[]; nextCursor: string | null }> {
  if (cursor && !cursor.includes(':')) throw new AppError('cursor must be a nextCursor from this endpoint: <workspaceId>:<id>', 400, 'BAD_CURSOR');
  const ids = await sortedWorkspaceIds();
  const [from, after] = cursor ? [cursor.slice(0, cursor.indexOf(':')), cursor.slice(cursor.indexOf(':') + 1) || null] : [ids[0], null];
  let i = ids.findIndex(id => id >= from!);
  let last = i >= 0 && ids[i] === from ? after : null;
  for (; i >= 0 && i < ids.length; i++, last = null) {
    const workspaceId = ids[i]!;
    const rows = await inWorkspace(tables, WALK_REASON, inCanvasWorkspace(workspaceId), () => read(last));
    if (rows.length === 0) continue;
    const next = rows.length < take ? ids[i + 1] : workspaceId;
    return { workspaceId, rows, nextCursor: next === undefined ? null : migrationCursor(next, next === workspaceId ? rows.at(-1)!.id : null) };
  }
  return { workspaceId: null, rows: [], nextCursor: null };
}

/** M1 work left in every workspace (counted per workspace), or in the canvases these users created. L4 is total minus sealed: a `NOT path` filter drops rows without the key. */
export async function countCanvasMigrationLeft(userIds?: string[]) {
  const per = await inEveryWorkspace(['Canvas', 'CanvasVersion'], async () => {
    const c = byCreator(userIds);
    const [canvases, L1, L2, L3, versions, sealed, L5] = await Promise.all([
      db.canvas.count({ where: c }),
      db.canvas.count({ where: { ...c, content: plainBlocks, isCollaborative: true } }),
      db.canvas.count({ where: { ...c, content: { path: ['_migrating'], equals: 'v1' } } }),
      db.canvas.count({ where: { ...c, content: plainBlocks, isCollaborative: false } }),
      db.canvasVersion.count({ where: { canvas: { is: c } } }),
      db.canvasVersion.count({ where: { canvas: { is: c }, content: { path: ['_enc'], equals: 'v1' } } }),
      db.canvas.count({ where: { ...c, AND: [{ content: { path: ['_enc'], equals: 'v1' } }, { content: { path: ['apply'], equals: 'markdown' } }] } }),
    ]);
    return { canvases, L1, L2, L3, L4: versions - sealed, L5 };
  });
  const sum = (k: keyof (typeof per)[number]) => per.reduce((n, w) => n + w[k], 0);
  return { canvases: sum('canvases'), L1: sum('L1'), L2: sum('L2'), L3: sum('L3'), L4: sum('L4'), L5: sum('L5') };
}

/** The M1 undo: the backed-up content, only while the row is still at `rev`. Any write since bumps updatedAt. */
// in the canvas's workspace: the calling admin's access would hide most canvases, and that reads as a conflict
export function restoreCanvasRow(workspaceId: string, canvasId: string, content: unknown, isCollaborative: boolean, rev: number): Promise<void> {
  return inWorkspace(['Canvas'], M1_REASON, inCanvasWorkspace(workspaceId), () =>
    transaction(['Canvas'], 'canvas migration M1 restore: the backed-up row on the current rev', DatabaseClient.getInstance(), async (tx) => {
      const row = await tx.canvas.findUnique({ where: { id: canvasId }, select: { content: true, updatedAt: true } });
      if (!row || canvasContentRev(row.content as never) !== rev) throw canvasRevConflict();
      const { count } = await tx.canvas.updateMany({
        where: { id: canvasId, updatedAt: row.updatedAt },
        data: { content: content as Prisma.InputJsonValue, isCollaborative },
      });
      if (count !== 1) throw canvasRevConflict();
    }),
  );
}

export const canvasRevConflict = () => new AppError('The canvas content changed; read it again and retry', 409, 'CANVAS_REV_CONFLICT');

// one canvas of M1 or its restore, in the canvas's workspace: its versions and its backup
const M1_REASON = 'canvas migration M1: one canvas, admin checked by the route';
const inCanvasWorkspace = (workspaceId: string) => ({ userId: SYSTEM_USER_ID, workspaceId, auditUserId: null });

const BACKUP_KEY = 'WORKSPACE_CANVAS_BACKUP';
// Enc refuses a body over 30 MB, and a part grows about 1.8x (base64, then encrypted and base64 again).
const BACKUP_PART_BYTES = 8 * 1024 * 1024;
const backupKeyReady = new Set<string>();

function backupStore() {
  if (!config.gcs.canvasBackupBucketName) throw new Error('GCS_CANVAS_BACKUP_BUCKET_NAME is not set');
  // the backup of a legacy canvas is plaintext; with these off, encryptBatch and decryptBatch pass it through
  if (!config.enc.enableDbEncryption || !config.enc.enableDbDecryption) {
    throw new Error('The canvas migration backup needs ENABLE_DB_ENCRYPTION and ENABLE_DB_DECRYPTION');
  }
  return getStorageService(config.gcs.canvasBackupBucketName);
}

/** `{ parts }`: the file in BACKUP_PART_BYTES slices, each base64 and encrypted under the workspace backup key, one call per part. */
async function encryptBackup(workspaceId: string, body: Buffer): Promise<Buffer> {
  const enc = getEncryptionProvider();
  if (!backupKeyReady.has(workspaceId)) {
    const { orgId } = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { orgId: true } });
    await enc.provisionEntity({ entityId: workspaceId, orgId, entityType: BACKUP_KEY });
    backupKeyReady.add(workspaceId);
  }
  const parts: string[] = [];
  for (let at = 0; at === 0 || at < body.length; at += BACKUP_PART_BYTES) {
    const value = body.subarray(at, at + BACKUP_PART_BYTES).toString('base64');
    parts.push((await enc.encryptBatch([{ value, entityId: workspaceId, entityType: BACKUP_KEY }]))[0]!);
  }
  return Buffer.from(JSON.stringify({ parts }));
}

async function decryptBackup(stored: Buffer): Promise<Buffer> {
  const { parts } = JSON.parse(stored.toString('utf8')) as { parts: string[] };
  const out: Buffer[] = [];
  for (const part of parts) out.push(Buffer.from((await getEncryptionProvider().decryptBatch([part]))[0]!, 'base64'));
  return Buffer.concat(out);
}

/** G1: the first backup file is never overwritten, so a rerun keeps the original. False when it was already there. */
export function putCanvasMigrationBackup(workspaceId: string, path: string, body: Buffer, contentType: string): Promise<boolean> {
  return inWorkspace(['Canvas', 'Workspace'], M1_REASON, inCanvasWorkspace(workspaceId), async () => {
    try {
      const store = backupStore();
      await store.uploadFileV2(await encryptBackup(workspaceId, body), { path, contentType, ifNotExists: true });
      return true;
    } catch (error) {
      // objectCreator can't replace, so GCS may answer 403 instead of 412 when the backup is there.
      if (!isPreconditionFailed(error) && !(await backupStore().fileExists(path))) throw error;
      return false;
    }
  });
}

export function hasCanvasMigrationBackup(workspaceId: string, path: string): Promise<boolean> {
  return inWorkspace(['Canvas'], M1_REASON, inCanvasWorkspace(workspaceId), () => backupStore().fileExists(path));
}

export function getCanvasMigrationBackup(workspaceId: string, path: string): Promise<Buffer> {
  return inWorkspace(['Canvas'], M1_REASON, inCanvasWorkspace(workspaceId), async () => decryptBackup(await backupStore().getFileBuffer(path)));
}

/** Every column restore needs to create a version M1 deleted. */
export function readCanvasMigrationVersions(workspaceId: string, canvasId: string) {
  return inWorkspace(['CanvasVersion'], M1_REASON, inCanvasWorkspace(workspaceId), async () =>
    await db.canvasVersion.findMany({
      where: { canvasId },
      select: { id: true, name: true, content: true, contentHash: true, createdBy: true, canvasConnectId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

export function resealCanvasMigrationVersion(workspaceId: string, versionId: string, content: Prisma.InputJsonValue, contentHash: string): Promise<void> {
  return inWorkspace(['CanvasVersion'], M1_REASON, inCanvasWorkspace(workspaceId), async () => {
    await db.canvasVersion.update({ where: { id: versionId }, data: { content, contentHash } });
  });
}

export function deleteCanvasMigrationVersion(workspaceId: string, versionId: string): Promise<void> {
  return inWorkspace(['CanvasVersion'], M1_REASON, inCanvasWorkspace(workspaceId), async () => {
    await db.canvasVersion.delete({ where: { id: versionId } });
  });
}

/** The backed-up version, created again when M1 deleted it as a hash duplicate. */
export function restoreCanvasMigrationVersion(
  workspaceId: string,
  canvasId: string,
  v: { id: string; name: string; content: unknown; contentHash: string; createdBy: string | null; canvasConnectId: string | null; createdAt: Date },
): Promise<void> {
  const data = { content: v.content as Prisma.InputJsonValue, contentHash: v.contentHash };
  return inWorkspace(['CanvasVersion'], M1_REASON, inCanvasWorkspace(workspaceId), async () => {
    await db.canvasVersion.upsert({
      where: { id: v.id },
      update: data,
      create: { ...data, id: v.id, canvasId, workspaceId, name: v.name, createdBy: v.createdBy, canvasConnectId: v.canvasConnectId, createdAt: v.createdAt },
    });
  });
}

export function readCanvasMigrationRow(workspaceId: string, canvasId: string) {
  return inWorkspace(['Canvas'], M1_REASON, inCanvasWorkspace(workspaceId), async () =>
    await db.canvas.findUnique({
      where: { id: canvasId },
      select: { id: true, workspaceId: true, content: true, isCollaborative: true, lastEditedAt: true, updatedAt: true },
    }),
  );
}

/** The workspace of a canvas named by an admin, or null when there is no such canvas. */
export const canvasWorkspaceId = (canvasId: string): Promise<string | null> =>
  resolveWorkspaceIdFromModel(db, 'canvas', { id: canvasId }).catch(() => null);

/** A page of canvases by id with every doc id they may have (legacy view/edit access ids), for the store key repair. */
export function readCanvasDocIdPage(cursor: string | null, take: number, only: { canvasIds?: string[]; userIds?: string[] } = {}) {
  return workspacePage(['Canvas'], cursor, take, async after =>
    await db.canvas.findMany({
      where: { AND: [after ? { id: { gt: after } } : {}, only.canvasIds ? { id: { in: only.canvasIds } } : {}, byCreator(only.userIds)] },
      orderBy: { id: 'asc' },
      take,
      select: { id: true, workspaceId: true, viewAccessId: true, editAccessId: true },
    }),
  );
}

export function readCanvasMigrationPage(cursor: string | null, take: number, userIds?: string[]) {
  return workspacePage(['Canvas'], cursor, take, async after =>
    await db.canvas.findMany({ where: { ...byCreator(userIds), ...(after ? { id: { gt: after } } : {}) }, select: { id: true }, orderBy: { id: 'asc' }, take }),
  );
}

/** One page of version rows by id, one workspace at a time. No DB FK: rows of a canvas already deleted are only counted, and left out with `userIds`. */
export async function readCanvasVersionMigrationPage(cursor: string | null, take: number, userIds?: string[]) {
  const { workspaceId, rows: page, nextCursor } = await workspacePage(['CanvasVersion', 'Canvas'], cursor, take, async after =>
    await db.canvasVersion.findMany({
      where: { ...(userIds ? { canvas: { is: byCreator(userIds) } } : {}), ...(after ? { id: { gt: after } } : {}) },
      select: { id: true }, orderBy: { id: 'asc' },
      take,
    }),
  );
  const rows = workspaceId
    ? await inWorkspace(['CanvasVersion', 'Canvas'], WALK_REASON, inCanvasWorkspace(workspaceId), async () =>
        await db.canvasVersion.findMany({
          where: { id: { in: page.map(r => r.id) }, canvas: { is: {} } },
          select: { id: true, canvasId: true, workspaceId: true, content: true },
          orderBy: { id: 'asc' },
        }),
      )
    : [];
  return { rows, scanned: page.length, nextCursor };
}

/** With `userIds`, orphan rows have no creator: left out, `orphanRows` is 0. */
export async function countCanvasVersionsM2(userIds?: string[]) {
  const per = await inEveryWorkspace(['CanvasVersion', 'Canvas'], async () => {
    const own = userIds ? { canvas: { is: byCreator(userIds) } } : {};
    const [total, orphanRows, sealedRows] = await Promise.all([
      db.canvasVersion.count({ where: own }),
      userIds ? 0 : db.canvasVersion.count({ where: { canvas: { isNot: {} } } }),
      db.canvasVersion.findMany({ where: { content: { path: ['_enc'], equals: 'v1' }, canvas: { is: byCreator(userIds) } }, select: { id: true } }),
    ]);
    return { total, orphanRows, sealedRows };
  });
  return {
    total: per.reduce((n, w) => n + w.total, 0),
    orphanRows: per.reduce((n, w) => n + w.orphanRows, 0),
    sealedRows: per.flatMap(w => w.sealedRows),
  };
}

/** Which of these canvas and version ids still have a row in any workspace: the version object sweep. */
export async function findLiveCanvasVersionIds(canvasIds: string[], versionIds: string[]) {
  const per = await inEveryWorkspace(['Canvas', 'CanvasVersion'], async () => {
    const [canvases, versions] = await Promise.all([
      db.canvas.findMany({ where: { id: { in: canvasIds } }, select: { id: true } }),
      db.canvasVersion.findMany({ where: { id: { in: versionIds } }, select: { id: true } }),
    ]);
    return { canvases: canvases.map(c => c.id), versions: versions.map(v => v.id) };
  });
  return { canvases: per.flatMap(w => w.canvases), versions: per.flatMap(w => w.versions) };
}
