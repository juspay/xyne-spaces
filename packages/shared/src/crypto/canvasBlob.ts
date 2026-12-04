import * as Y from 'yjs';
import type { ReadonlyJSONObject } from '@rocicorp/zero';
import type { CanvasContentKeys } from './canvasKeys.js';
import { fromBase64, toBase64 } from './keyring.js';

/** envelope. `stateHash`, `contentHash` and `apply` sit outside the AES-GCM data. */
export type CanvasBlob = {
  _enc: 'v1';
  keyVersion: number;
  data: string;
  stateHash?: string;
  /** keyed HMAC of the sealed plaintext; only the browser and claw-auth set it, never Enc. */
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
/** `id` is the item's index in Enc's canvas/reply answer, stored on the item. */
export const canvasMarkedAad = (canvasId: string, id: number): string =>
  `canvas-marked/v1|${canvasId}|${id}`;
export const canvasRawAad = (canvasId: string): string => `canvas-raw/v1|${canvasId}`;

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
  return { _enc: 'v1', keyVersion: 1, data: toBase64(data) };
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
