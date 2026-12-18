import { Readable } from 'node:stream';
import { config } from '@/config/env';
import type { TransitCaller } from './types';

/**
 * A file the backend relays but cannot read, run through one of the transformer's file
 * transforms by the encryption service (`POST /internal/encryption/file/transform`): it opens the
 * XEF1 container chunk by chunk, streams the plaintext to the transformer, and answers by `output`
 * (`stored`: bytes as a container under the workspace storage key, to store as is, unread):
 * - `facts`: the transform's JSON object (ids, counts, names; never content).
 * - `value`: `{ value }`, the transform's text sealed under the workspace's key.
 * - `values`: `{ values, facts? }`, every entry of the transform's `values` sealed under the workspace's key
 *   (order kept) and its `facts` as they are (text extracted from a file, to keep sealed).
 * - `file`: the transform's bytes as a transit container for `caller` (a Readable, not held whole).
 * `source` says whose key opens the container: `stored` (the workspace's storage key) or
 * `transit` (the client's own upload: `caller` names the key). The container is streamed both ways.
 */
export async function transformFile(params: {
  workspaceId: string;
  transform: string;
  inputs?: Record<string, unknown>;
  source: 'stored' | 'transit';
  output: 'facts' | 'value' | 'values' | 'file' | 'stored';
  /** Needed for a `transit` source or a `file` output. */
  caller?: TransitCaller;
  container: Readable | AsyncIterable<Buffer>;
}): Promise<{ facts: Record<string, unknown> } | { value: string } | { values: string[]; facts?: Record<string, unknown> } | { file: Readable }> {
  const { container, caller, ...rest } = params;
  const header = Buffer.from(JSON.stringify({ ...rest, ...caller }), 'utf8').toString('base64');
  const body = Readable.toWeb(container instanceof Readable ? container : Readable.from(container));
  const res = await fetch(`${config.internal.encryptionServiceUrl.replace(/\/+$/, '')}/internal/encryption/file/transform`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-s2s-key': config.internal.encryptionS2sKey,
      'x-transform-params': header,
    },
    body: body as unknown as RequestInit['body'],
    // The container is sent as it is read: no length known up front.
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });

  if (!res.ok) {
    // The body is JSON `{ error, message, code }`, never content.
    const failure = (await res.json().catch(() => ({}))) as { code?: unknown };
    const code = typeof failure.code === 'string' ? ` (${failure.code})` : '';
    throw new Error(`File transform "${params.transform}" failed: status ${res.status}${code}`);
  }
  if (params.output === 'file' || params.output === 'stored') {
    if (!res.body) throw new Error(`File transform "${params.transform}" answered no body`);
    return { file: Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]) };
  }
  const answer = (await res.json()) as Record<string, unknown>;
  if (params.output === 'value') return { value: answer.value as string };
  if (params.output === 'values') return { values: answer.values as string[], facts: answer.facts as Record<string, unknown> | undefined };
  return { facts: answer };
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
}): Promise<Awaited<ReturnType<typeof transformFile>> | null> {
  const { getStorageService } = await import('@/services/storage');
  const { SafeStorageService } = await import('@/services/storage/safeStorageService');
  const storage = getStorageService();
  const container = storage instanceof SafeStorageService ? await storage.storedContainer(params.path) : null;
  if (!container) return null;
  const { path: _path, ...rest } = params;
  return transformFile({ ...rest, source: 'stored', container });
}
