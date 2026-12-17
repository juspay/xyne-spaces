import { Prisma } from '@prisma/client';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { versionObjectsOn } from '@/services/canvasVersionStore';
import { DatabaseClient } from '@/database/client';
import type { DbTx } from '@/database/db';
import { logger } from '@/utils/logger';
import { deleteCanvasVersionObject, getCanvasVersionObject, hasCanvasVersionObject, putCanvasVersionObject } from '@/bypassAcl/canvasVersionServices';

export type CanvasVersionRow = {
  id: string;
  workspaceId: string;
  canvasId: string;
  name: string;
  content: unknown;
  contentHash: string;
  createdBy: string | null;
  canvasConnectId?: string | null;
};

/**
 * The one version write: dedupe on `contentHash` (the existing row gets `onDuplicate`), then the
 * GCS object, then the row, which keeps a copy of the content until the column goes. Returns the row id.
 */
export async function saveCanvasVersion(
  db: Pick<DbTx, 'canvasVersion'>,
  row: CanvasVersionRow,
  onDuplicate: { name?: string; updatedAt?: Date },
): Promise<string> {
  const existing = await db.canvasVersion.findUnique({
    where: { canvasId_contentHash: { canvasId: row.canvasId, contentHash: row.contentHash } },
    select: { id: true },
  });
  if (existing) {
    await db.canvasVersion.update({ where: { id: existing.id }, data: onDuplicate });
    return existing.id;
  }
  // plain versions (unkeyed canvases) stay in the row until they are sealed.
  const toGcs = versionObjectsOn() && isEncryptedBlob(row.content);
  if (toGcs) await putCanvasVersionObject(row.workspaceId, row.canvasId, row.id, row.content as Parameters<typeof putCanvasVersionObject>[3]);
  try {
    await db.canvasVersion.create({
      data: { ...row, content: row.content as Prisma.InputJsonValue, canvasConnectId: row.canvasConnectId ?? null },
    });
  } catch (error) {
    if (toGcs && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      await deleteCanvasVersionObject(row.workspaceId, row.canvasId, row.id);
    }
    throw error;
  }
  return row.id;
}

/**
 * Dual write while the row keeps a copy: call before a version row is written with `content`. A sealed version gets
 * its object (a replay finds it there), a plain one has none: plain versions stay in the row until they are sealed.
 */
export async function syncCanvasVersionObject(workspaceId: string, canvasId: string, versionId: string, content: unknown): Promise<void> {
  if (!versionObjectsOn()) return;
  const has = await hasCanvasVersionObject(workspaceId, canvasId, versionId);
  if (!isEncryptedBlob(content)) {
    if (has) await deleteCanvasVersionObject(workspaceId, canvasId, versionId);
  } else if (!has) {
    await putCanvasVersionObject(workspaceId, canvasId, versionId, content);
  }
}

/**
 * A version's content for an answer to a reader: its GCS object as stored (a string the answer step seals to the
 * reader), else the row (sealed blob, or plain blocks); null when the version is not on this canvas.
 */
export async function readCanvasVersionContent(workspaceId: string, canvasId: string, versionId: string): Promise<unknown> {
  const row = await DatabaseClient.getInstance().canvasVersion.findFirst({
    where: { id: versionId, canvasId },
    select: { content: true },
  });
  if (!row) return null;
  if (!versionObjectsOn() || !isEncryptedBlob(row.content)) return row.content;
  try {
    const blob = await getCanvasVersionObject(workspaceId, canvasId, versionId);
    if (blob) return blob;
    logger.warn('[CanvasVersion] no GCS object, read the row', { canvasId, versionId });
  } catch (error) {
    logger.warn('[CanvasVersion] GCS read failed, read the row', { canvasId, versionId, error });
  }
  return row.content;
}
