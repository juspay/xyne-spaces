import type { CanvasBlob } from '@xyne/shared/crypto/canvasBlob';
import { isEncryptedBlob } from '@xyne/shared/crypto/canvasBlob';
import { config } from '@/config/env';
import { getStorageService } from '@/services/storage/storageServiceFactory';
import { getEncryptionProvider } from '@/services/encryption';
import { prepareYSweetDocKey } from '@/services/ysweetDocKeys';

/**
 * One immutable object per canvas version: `{canvasId}/{versionId}.json`, the blob (CanvasContentKey) encrypted again
 * by Enc under the canvas's own y-sweet store key (`CANVAS_STORE`): the doc and its versions share one store key.
 * An object written before that is the plain blob JSON, and reads it as it is.
 */
export const versionObjectKey = (canvasId: string, versionId: string): string => `${canvasId}/${versionId}.json`;

/**
 * Version objects only while Enc encrypts and decrypts and canvases have store keys: with ENABLE_DB_ENCRYPTION off its
 * encrypt passes the value through, and a write-once object would never get the store key. Off: versions stay in the
 * row, M2 writes the objects later.
 */
export const versionObjectsOn = (): boolean =>
  !!config.gcs.canvasVersionsBucketName &&
  config.enc.enableDbEncryption &&
  config.enc.enableDbDecryption &&
  config.enc.enableStorageEncryption;

function store() {
  if (!config.gcs.canvasVersionsBucketName) throw new Error('GCS_CANVAS_VERSIONS_BUCKET_NAME is not set');
  if (!versionObjectsOn()) throw new Error('Canvas version objects need ENABLE_DB_ENCRYPTION, ENABLE_DB_DECRYPTION and ENABLE_STORAGE_ENCRYPTION');
  return getStorageService(config.gcs.canvasVersionsBucketName);
}

/** Writes once: a second write of the same version is refused by GCS (ifGenerationMatch 0). */
export async function putCanvasVersion(canvasId: string, versionId: string, blob: CanvasBlob): Promise<void> {
  if (!isEncryptedBlob(blob)) throw new Error('Canvas version must be a sealed blob');
  // a canvas not opened since storage encryption has no store key yet: make it as a y-sweet open would
  await prepareYSweetDocKey(canvasId);
  const [sealed] = await getEncryptionProvider().encryptBatch([{ value: JSON.stringify(blob), entityId: canvasId, entityType: 'CANVAS_STORE' }]);
  await store().uploadFileV2(Buffer.from(sealed!), {
    path: versionObjectKey(canvasId, versionId),
    contentType: 'text/plain',
    ifNotExists: true,
  });
}

export async function getCanvasVersion(canvasId: string, versionId: string): Promise<CanvasBlob | null> {
  const s = store();
  const key = versionObjectKey(canvasId, versionId);
  if (!(await s.fileExists(key))) return null;
  const [json] = await getEncryptionProvider().decryptBatch([(await s.getFileBuffer(key)).toString('utf8')]);
  return JSON.parse(json!) as CanvasBlob;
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
