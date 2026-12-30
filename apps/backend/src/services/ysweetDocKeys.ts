import { resolveYSweetDocWorkspaceId } from '@/bypassAcl/ysweetServices';
import { config } from '@/config/env';
import { getEncryptionProvider, type YSweetDocKey } from '@/services/encryption';

/**
 * Keys of the canvas docs y-sweet encrypts itself (its Y_SWEET_STORE_ENCRYPTION), while
 * canvas encryption is on (CANVAS_CONTENT_ENCRYPTION_ENABLED). The backend sends a doc's key, sealed to y-sweet, on every call
 * that can load the doc (ticket, as-update, update); y-sweet never asks for one.
 */

/** The doc's key sealed to y-sweet, for a call that can load the doc; null with canvas encryption off. */
export async function prepareYSweetDocKey(docId: string): Promise<YSweetDocKey | null> {
  if (!config.ysweet.contentEncryption) {
    return null;
  }
  const workspaceId = await resolveYSweetDocWorkspaceId(docId);
  if (!workspaceId) {
    throw new Error(`No canvas owns y-sweet doc ${docId}`);
  }
  // Enc returns the recorded key first; `create` only makes one for a doc it has no record of.
  return await getEncryptionProvider().sealYSweetDocKey({ workspaceId, docId, keyType: 'STORAGE', create: true });
}
