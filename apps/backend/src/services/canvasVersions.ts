import { Prisma } from '@prisma/client';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { versionObjectsOn } from '@/services/canvasVersionStore';
import { DatabaseClient } from '@/database/client';
import type { DbTx } from '@/database/db';
import { logger } from '@/utils/logger';
import { getEncryptionProvider } from '@/services/encryption';
import type { TransitCaller } from '@/services/encryption/types';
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
 * A version's content for `reader`: its GCS object, which Enc seals to the reader's transit key (the backend never
 * opens it), else the row (sealed blob, or plain blocks); null when the version is not on this canvas.
 */
export async function readCanvasVersionContent(workspaceId: string, canvasId: string, versionId: string, reader: TransitCaller): Promise<unknown> {
  const row = await DatabaseClient.getInstance().canvasVersion.findFirst({
    where: { id: versionId, canvasId },
    select: { content: true },
  });
  if (!row) return null;
  if (!versionObjectsOn() || !isEncryptedBlob(row.content)) return row.content;
  try {
    const object = await getCanvasVersionObject(workspaceId, canvasId, versionId);
    if (object) {
      // sealed here, not in the answer step: a store key or an Enc that can't open it still leaves the row.
      const { body } = await getEncryptionProvider().transformResponse({ content: object }, reader, workspaceId);
      if (typeof body.content === 'string' && body.content.startsWith('ENC:v1|tk-')) return body.content;
      throw new Error('the version object was not sealed to the reader');
    }
    logger.warn('[CanvasVersion] no GCS object, read the row', { canvasId, versionId });
  } catch (error) {
    logger.warn('[CanvasVersion] GCS read failed, read the row', { canvasId, versionId, error });
  }
  return row.content;
}
