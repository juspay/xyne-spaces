import type { Prisma } from '@prisma/client';
import { canvasContentRev } from '@xyne/shared/zero/mutators';
import { isPreconditionFailed } from '@xyne/storage';
import { config } from '@/config/env';
import { DatabaseClient, db } from '@/database/client';
import { SYSTEM_USER_ID } from '@/database/tenant/context';
import { AppError } from '@/middleware/errorHandler';
import { getEncryptionProvider } from '@/services/encryption';
import { getStorageService } from '@/services/storage';
import { asSystem, inWorkspace, transaction } from './base';

// array_contains [] compiles to `@> '[]' AND jsonb_typeof = 'array'`: plain blocks only.
const plainBlocks = { array_contains: [] } satisfies Prisma.JsonFilter;

// no ids: every canvas
const byCreator = (userIds?: string[]) => (userIds ? { createdBy: { in: userIds } } : {}) satisfies Prisma.CanvasWhereInput;

/** M1 work left in every workspace, or in the canvases these users created. L4 is total minus sealed: a `NOT path` filter drops rows without the key. */
export function countCanvasMigrationLeft(userIds?: string[]) {
  return asSystem(['Canvas', 'CanvasVersion'], 'canvas migration M1 status: counts across every workspace', async () => {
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

export function readCanvasMigrationRow(canvasId: string) {
  return asSystem(['Canvas'], 'canvas migration M1 spans every workspace', async () =>
    await db.canvas.findUnique({
      where: { id: canvasId },
      select: { id: true, workspaceId: true, content: true, isCollaborative: true, lastEditedAt: true, updatedAt: true },
    }),
  );
}

/** A page of canvases by id with every doc id they may have (legacy view/edit access ids), for the store key repair. */
export function readCanvasDocIdPage(cursor: string | null, take: number, only: { canvasIds?: string[]; userIds?: string[] } = {}) {
  return asSystem(['Canvas'], 'canvas store key repair and migration restore walk canvases', async () =>
    await db.canvas.findMany({
      where: { AND: [cursor ? { id: { gt: cursor } } : {}, only.canvasIds ? { id: { in: only.canvasIds } } : {}, byCreator(only.userIds)] },
      orderBy: { id: 'asc' },
      take,
      select: { id: true, workspaceId: true, viewAccessId: true, editAccessId: true },
    }),
  );
}

export function readCanvasMigrationPage(cursor: string | null, take: number, userIds?: string[]) {
  return asSystem(['Canvas'], 'canvas migration M1 walks every canvas', async () =>
    await db.canvas.findMany({ where: { ...byCreator(userIds), ...(cursor ? { id: { gt: cursor } } : {}) }, select: { id: true }, orderBy: { id: 'asc' }, take }),
  );
}

/** One page of version rows by id, every workspace. No DB FK: rows of a canvas already deleted are only counted, and left out with `userIds`. */
export function readCanvasVersionMigrationPage(cursor: string | null, take: number, userIds?: string[]) {
  return asSystem(['CanvasVersion', 'Canvas'], 'canvas migration M2 spans every workspace', async () => {
    const page = await db.canvasVersion.findMany({
      where: { ...(userIds ? { canvas: { is: byCreator(userIds) } } : {}), ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true }, orderBy: { id: 'asc' },
      take,
    });
    const rows = await db.canvasVersion.findMany({
      where: { id: { in: page.map(r => r.id) }, canvas: { is: {} } },
      select: { id: true, canvasId: true, workspaceId: true, content: true },
      orderBy: { id: 'asc' },
    });
    return { rows, scanned: page.length, lastId: page.at(-1)?.id ?? cursor };
  });
}

/** With `userIds`, orphan rows have no creator: left out, `orphanRows` is 0. */
export function countCanvasVersionsM2(userIds?: string[]) {
  return asSystem(['CanvasVersion', 'Canvas'], 'canvas migration M2 status: counts across every workspace', async () => {
    const own = userIds ? { canvas: { is: byCreator(userIds) } } : {};
    const [total, orphanRows, sealedRows] = await Promise.all([
      db.canvasVersion.count({ where: own }),
      userIds ? 0 : db.canvasVersion.count({ where: { canvas: { isNot: {} } } }),
      db.canvasVersion.findMany({ where: { content: { path: ['_enc'], equals: 'v1' }, canvas: { is: byCreator(userIds) } }, select: { id: true } }),
    ]);
    return { total, orphanRows, sealedRows };
  });
}

/** Which of these canvas and version ids still have a row, every workspace: the version object sweep. */
export function findLiveCanvasVersionIds(canvasIds: string[], versionIds: string[]) {
  return asSystem(['Canvas', 'CanvasVersion'], 'canvas version orphan sweep spans every workspace', async () => {
    const [canvases, versions] = await Promise.all([
      db.canvas.findMany({ where: { id: { in: canvasIds } }, select: { id: true } }),
      db.canvasVersion.findMany({ where: { id: { in: versionIds } }, select: { id: true } }),
    ]);
    return { canvases: canvases.map(c => c.id), versions: versions.map(v => v.id) };
  });
}
