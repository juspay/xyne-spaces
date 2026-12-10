import type { CanvasBlob } from '@xyne/shared/crypto/canvasBlob';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { config } from '@/config/env';
import { getStorageService } from '@/services/storage/storageServiceFactory';

/**
 * One immutable object per canvas version: `{canvasId}/{versionId}.json`, the layer-1 blob (CanvasContentKey)
 * sealed again under the workspace storage key by SafeStorageService. Callers run in the canvas's workspace context.
 */
export const versionObjectKey = (canvasId: string, versionId: string): string => `${canvasId}/${versionId}.json`;

function store() {
  if (!config.gcs.canvasVersionsBucketName) throw new Error('GCS_CANVAS_VERSIONS_BUCKET_NAME is not set');
  // layer 2 would be skipped silently with storage encryption off
  if (!config.enc.enableStorageEncryption) throw new Error('Canvas versions need ENABLE_STORAGE_ENCRYPTION');
  return getStorageService(config.gcs.canvasVersionsBucketName);
}

/** Writes once: a second write of the same version is refused by GCS (ifGenerationMatch 0). */
export async function putCanvasVersion(canvasId: string, versionId: string, blob: CanvasBlob): Promise<void> {
  if (!isEncryptedBlob(blob)) throw new Error('Canvas version must be a sealed blob');
  await store().uploadFileV2(Buffer.from(JSON.stringify(blob)), {
    path: versionObjectKey(canvasId, versionId),
    contentType: 'application/json',
    ifNotExists: true,
  });
}

export async function getCanvasVersion(canvasId: string, versionId: string): Promise<CanvasBlob | null> {
  const s = store();
  const key = versionObjectKey(canvasId, versionId);
  if (!(await s.fileExists(key))) return null;
  return JSON.parse((await s.getFileBuffer(key)).toString('utf8')) as CanvasBlob;
}

export async function hasCanvasVersion(canvasId: string, versionId: string): Promise<boolean> {
  return store().fileExists(versionObjectKey(canvasId, versionId));
}

export async function deleteCanvasVersion(canvasId: string, versionId: string): Promise<void> {
  await store().deleteFile(versionObjectKey(canvasId, versionId));
}

/** Deletes every version object of the canvas. Lists by the canvas prefix, so it works before or after the rows are gone. */
export async function deleteCanvasVersions(canvasId: string): Promise<number> {
  const s = store();
  const files = await s.listFiles(`${canvasId}/`);
  await Promise.all(files.map(f => s.deleteFile(f.name)));
  return files.length;
}
