import { Prisma } from '@prisma/client';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import type { DbTx } from '@/database/db';
import { deleteCanvasVersion, getCanvasVersion, putCanvasVersion } from '@/services/canvasVersionStore';
import { logger } from '@/utils/logger';
import { inWorkspace } from '@/bypassAcl/base';
import { SYSTEM_USER_ID } from '@/database/tenant/context';

// the object is sealed under the canvas workspace's storage key, whoever the caller is.
const inCanvasWorkspace = <T>(workspaceId: string, fn: () => Promise<T>): Promise<T> =>
  inWorkspace(['CanvasVersion'], 'canvas version GCS object: the canvas workspace storage key', { userId: SYSTEM_USER_ID, workspaceId, auditUserId: null }, fn);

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
  const toGcs = !!config.gcs.canvasVersionsBucketName && isEncryptedBlob(row.content);
  if (toGcs) await inCanvasWorkspace(row.workspaceId, () => putCanvasVersion(row.canvasId, row.id, row.content as Parameters<typeof putCanvasVersion>[2]));
  try {
    await db.canvasVersion.create({
      data: { ...row, content: row.content as Prisma.InputJsonValue, canvasConnectId: row.canvasConnectId ?? null },
    });
  } catch (error) {
    if (toGcs && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      await inCanvasWorkspace(row.workspaceId, () => deleteCanvasVersion(row.canvasId, row.id));
    }
    throw error;
  }
  return row.id;
}

/** A version's content (layer-1 blob, or plain blocks), or null when the version is not on this canvas. */
export async function readCanvasVersionContent(workspaceId: string, canvasId: string, versionId: string): Promise<unknown> {
  const row = await DatabaseClient.getInstance().canvasVersion.findFirst({
    where: { id: versionId, canvasId },
    select: { content: true },
  });
  if (!row) return null;
  if (!config.gcs.canvasVersionsBucketName || !isEncryptedBlob(row.content)) return row.content;
  try {
    const blob = await inCanvasWorkspace(workspaceId, () => getCanvasVersion(canvasId, versionId));
    if (blob) return blob;
    logger.warn('[CanvasVersion] no GCS object, read the row', { canvasId, versionId });
  } catch (error) {
    logger.warn('[CanvasVersion] GCS read failed, read the row', { canvasId, versionId, error });
  }
  return row.content;
}
