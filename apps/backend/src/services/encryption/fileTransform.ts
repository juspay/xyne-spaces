import { getStorageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';
import { getEncryptionProvider } from './provider';
import type { TransformFileInput, TransformFileResult, TransitCaller } from './types';

/**
 * A file the backend relays but cannot read, run through one of the transformer's file
 * transforms by the encryption service (the provider's transformFile): it opens the XEF1
 * container chunk by chunk, streams the plaintext to the transformer, and answers by `output`
 * (`stored`: bytes as a container under the workspace storage key, to store as is, unread):
 * - `facts`: the transform's JSON object (ids, counts, names; never content).
 * - `value`: `{ value }`, the transform's text sealed under the workspace's key.
 * - `values`: `{ values, facts? }`, every entry of the transform's `values` sealed under the workspace's key
 *   (order kept) and its `facts` as they are (text extracted from a file, to keep sealed).
 * - `file`: the transform's bytes as a transit container for `caller` (a Readable, not held whole).
 * `source` says whose key opens the container: `stored` (the workspace's storage key) or
 * `transit` (the client's own upload: `caller` names the key). The container is streamed both ways.
 * A failure names the transform, the status and the service's error code (never content).
 */
export async function transformFile(params: TransformFileInput): Promise<TransformFileResult> {
  try {
    return await getEncryptionProvider().transformFile(params);
  } catch (error) {
    const { status, body } = error as { status?: number; body?: { code?: unknown } };
    const code = typeof body?.code === 'string' ? ` (${body.code})` : '';
    throw new Error(`File transform "${params.transform}" failed: status ${status ?? 'none'}${code}`);
  }
}

/**
 * A stored file through a transform (see transformFile): read as stored and opened only in the
 * encryption service. Null when the object is not an encrypted container (storage encryption off,
 * or an older plaintext object): the caller then reads it as before.
 */
export async function transformStoredFile(params: {
  path: string;
  workspaceId: string;
  transform: string;
  inputs?: Record<string, unknown>;
  output: 'facts' | 'value' | 'values' | 'file' | 'stored';
  caller?: TransitCaller;
}): Promise<TransformFileResult | null> {
  const storage = getStorageService();
  const container = storage instanceof SafeStorageService ? await storage.storedContainer(params.path) : null;
  if (!container) return null;
  const { workspaceId, transform, inputs, output, caller } = params;
  return transformFile({ workspaceId, transform, inputs, output, caller, source: 'stored', container });
}
