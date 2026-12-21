/**
 * A sealed text field stored as a file, without the backend opening it (brain-ingest-flow.md, step E).
 * The brain's pages and call sources arrive from Claw as sealed fields (workspace-DEK ciphertext, an
 * `UnreadableString` to the handler). The encryption service opens the value and seals it whole as a
 * file container under the workspace's storage key (`seal-value`); the bytes are stored as they come.
 */
import { FILE_CHUNK_OVERHEAD } from '@xyne/shared';
import { openForEncryptionService, type UnreadableString } from '@xyne/spec';
import type { UploadResult } from '@xyne/storage';
import { getEncryptionProvider } from '@/services/encryption';
import { getStorageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';

export async function storeSealedTextFile(args: {
  workspaceId: string;
  value: UnreadableString;
  /** The file's name in the Knowledge Base. */
  fileName: string;
  contentType: string;
  /** The collection (folder) the file goes into: the storage path's scope, as for an upload. */
  folderId: string;
}): Promise<UploadResult> {
  const storage = getStorageService();
  if (!(storage instanceof SafeStorageService)) {
    throw new Error('A sealed text file can only be stored with storage encryption on');
  }
  // Door 4: the value goes to the encryption service still sealed; nothing here reads it.
  const sealed = await getEncryptionProvider().sealValueFile({
    workspaceId: args.workspaceId,
    value: openForEncryptionService(args.value),
  });
  const bytes = Buffer.concat([Buffer.from(sealed.header, 'base64'), ...sealed.chunks]);
  const plaintextBytes = sealed.chunks.reduce((n, c) => n + c.length - FILE_CHUNK_OVERHEAD, 0);
  return storage.uploadSealedContainer(bytes, plaintextBytes, {
    filename: args.fileName,
    contentType: args.contentType,
    scopeType: 'collection',
    scopeId: args.folderId,
    metadata: { originalName: args.fileName, uploadedAt: new Date().toISOString() },
  });
}
