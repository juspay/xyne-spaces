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
  /** keyed HMAC of the sealed plaintext; set by the browser, claw-auth and Enc's seal-version. */
  contentHash?: string;
  /** a version blob (`{ v: 2, blocks }` inside); plain so SQL can count the unmigrated ones. */
  v?: 2;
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
/** `id` is the item's index in Enc's canvas/reply answer, stored on the item. */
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

/** plaintext of `canvases.content`. `blocks` is null in a markdown reply (`apply: "markdown"`). */
export interface CanvasDbContent {
  v: 1;
  blocks: unknown[] | null;
  markdown: string;
}

const plaintextOf = (blocks: unknown[], markdown: string): string =>
  JSON.stringify({ v: 1, blocks, markdown } satisfies CanvasDbContent);

/** the `contentHash` a blob of these blocks gets: same text, same hash. */
export const canvasContentHash = (
  keys: CanvasContentKeys,
  blocks: unknown[],
  markdown: string,
): Promise<string> => contentHash(keys, plaintextOf(blocks, markdown));

export async function sealCanvasContent(
  keys: CanvasContentKeys,
  canvasId: string,
  blocks: unknown[],
  markdown: string,
  stateHash?: string,
): Promise<CanvasBlob> {
  const plain = plaintextOf(blocks, markdown);
  const [blob, hash] = await Promise.all([
    sealBlob(keys, canvasContentAad(canvasId), plain),
    contentHash(keys, plain),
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

/** plaintext of a version blob: blocks only, same AAD as the head, so `openCanvasContent` reads its `.blocks`. */
export interface CanvasVersionContent {
  v: 2;
  blocks: unknown[];
}

const versionPlaintextOf = (blocks: unknown[]): string => JSON.stringify({ v: 2, blocks } satisfies CanvasVersionContent);

export const canvasVersionHash = (keys: CanvasContentKeys, blocks: unknown[]): Promise<string> =>
  contentHash(keys, versionPlaintextOf(blocks));

export async function sealCanvasVersion(
  keys: CanvasContentKeys,
  canvasId: string,
  blocks: unknown[],
): Promise<CanvasBlob> {
  const plain = versionPlaintextOf(blocks);
  const [blob, hash] = await Promise.all([
    sealBlob(keys, canvasContentAad(canvasId), plain),
    contentHash(keys, plain),
  ]);
  return { ...blob, v: 2, contentHash: hash };
}

export const isCanvasVersionV2 = (content: unknown): boolean => isEncryptedBlob(content) && content.v === 2;

/** a version blob (v2) or an older head-format version (v1, `blocks` null for a markdown reply). */
export async function openCanvasVersion(
  keys: CanvasContentKeys,
  canvasId: string,
  blob: CanvasBlob,
): Promise<CanvasVersionContent | CanvasDbContent> {
  return JSON.parse(await openBlob(keys, canvasContentAad(canvasId), blob)) as CanvasVersionContent | CanvasDbContent;
}
