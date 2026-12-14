import * as Y from 'yjs';
import type { ReadonlyJSONObject } from '@rocicorp/zero';
import type { CanvasContentKeys } from './canvasKeys.js';
import { fromBase64, toBase64 } from './keyring.js';

/** envelope. `stateHash`, `contentHash` and `apply` sit outside the AES-GCM data. */
export type CanvasBlob = {
  _enc: 'v1';
  /** @deprecated always 1 and never read: a canvas key has no versions. Kept because stored blobs carry it. */
  keyVersion?: number;
  data: string;
  stateHash?: string;
  /** keyed HMAC of the blocks alone (`JSON.stringify(blocks)`): browser and server markdown differ. */
  contentHash?: string;
  apply?: 'markdown';
  /** bumped by every DB write; a write sends the rev it read as `baseRev`. */
  rev?: number;
};

/** BlockNote blocks as JSON: the plain `canvases.content` of a canvas without a key. */
export type CanvasBlocks = ReadonlyJSONObject[];

/** written before the canvas key exists; `legacy` is the plaintext already in the DB. */
export type CanvasMigratingMarker = {
  _migrating: 'v1';
  legacySv: string;
  legacy: CanvasBlocks;
  rev?: number;
};

/** what `canvases.content` holds. */
export type CanvasStoredContent = CanvasBlob | CanvasMigratingMarker | CanvasBlocks;

export const canvasContentAad = (canvasId: string): string => `canvas-content/v1|${canvasId}`;
export const canvasAnchorAad = (canvasId: string, threadId: string): string =>
  `canvas-anchor/v1|${canvasId}|${threadId}`;
/** `id` is the item's index in Enc's call-summary compose answer, stored on the item. */
export const canvasMarkedAad = (canvasId: string, id: number): string =>
  `canvas-marked/v1|${canvasId}|${id}`;

/** A search chunk carries no position (hits return a selection of chunks), so the AAD binds the canvas only. */
export const canvasChunkAad = (canvasId: string): string => `canvas-chunk/v1|${canvasId}`;
/** A canvas search chunk as the vespa gateway stores it: `CC:v1|` + blob data. */
export const CANVAS_CHUNK_PREFIX = 'CC:v1|';

export const isCanvasChunk = (v: unknown): v is string =>
  typeof v === 'string' && v.startsWith(CANVAS_CHUNK_PREFIX);

export const openCanvasChunk = (keys: CanvasContentKeys, canvasId: string, chunk: string): Promise<string> =>
  openBlob(keys, canvasChunkAad(canvasId), {
    _enc: 'v1',
    data: chunk.slice(CANVAS_CHUNK_PREFIX.length),
  });

/**
 * Blocks as every contentHash hashes them: sorted keys, JSON's undefined rules (an object drops the key, an array
 * holds null). The same on both sides of a JSON hop, and for blocks a doc renders.
 */
export const canonicalBlocks = (v: unknown): unknown =>
  v === undefined ? null : v === null || typeof v !== 'object' ? v : Array.isArray(v) ? v.map(canonicalBlocks)
    : Object.fromEntries(Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined)
      .map(k => [k, canonicalBlocks((v as Record<string, unknown>)[k])]));

export const isEncryptedBlob = (v: unknown): v is CanvasBlob =>
  typeof v === 'object' && v !== null && (v as { _enc?: unknown })._enc === 'v1';

const hex = (b: ArrayBuffer): string =>
  Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');

export async function sealBlob(
  keys: CanvasContentKeys,
  aad: string,
  plaintext: string,
): Promise<CanvasBlob> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) },
      keys.gcm,
      new TextEncoder().encode(plaintext),
    ),
  );
  const data = new Uint8Array(12 + ct.length);
  data.set(iv, 0);
  data.set(ct, 12);
  return { _enc: 'v1', data: toBase64(data) };
}

export async function openBlob(keys: CanvasContentKeys, aad: string, blob: CanvasBlob): Promise<string> {
  if (!isEncryptedBlob(blob)) throw new Error('Canvas blob is not encrypted');
  const b = fromBase64(blob.data);
  const pt = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: b.slice(0, 12),
      additionalData: new TextEncoder().encode(aad),
    },
    keys.gcm,
    b.slice(12),
  );
  return new TextDecoder().decode(pt);
}

/** hex HMAC-SHA256 under HKDF(CanvasContentKey, "canvas-hash/v1"). */
export async function contentHash(keys: CanvasContentKeys, json: string): Promise<string> {
  return hex(await crypto.subtle.sign('HMAC', keys.hmac, new TextEncoder().encode(json)));
}

/** a state vector alone misses delete-only edits, a snapshot does not. */
export async function stateHash(doc: Y.Doc): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', Y.encodeSnapshot(Y.snapshot(doc)).slice()));
}

/** plaintext of a canvas blob, the head and every version. `blocks` is null in a markdown reply (`apply: "markdown"`). */
export interface CanvasDbContent {
  v: 1;
  blocks: unknown[] | null;
  markdown: string;
}

const plaintextOf = (blocks: unknown[], markdown: string): string =>
  JSON.stringify({ v: 1, blocks, markdown } satisfies CanvasDbContent);

export async function sealCanvasContent(
  keys: CanvasContentKeys,
  canvasId: string,
  blocks: unknown[],
  markdown: string,
  stateHash?: string,
): Promise<CanvasBlob> {
  const [blob, hash] = await Promise.all([
    sealBlob(keys, canvasContentAad(canvasId), plaintextOf(blocks, markdown)),
    contentHash(keys, JSON.stringify(blocks)),
  ]);
  return { ...blob, contentHash: hash, ...(stateHash ? { stateHash } : {}) };
}

export async function openCanvasContent(
  keys: CanvasContentKeys,
  canvasId: string,
  blob: CanvasBlob,
): Promise<CanvasDbContent> {
  return JSON.parse(await openBlob(keys, canvasContentAad(canvasId), blob)) as CanvasDbContent;
}

