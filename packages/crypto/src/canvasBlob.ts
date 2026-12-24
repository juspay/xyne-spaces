import * as Y from 'yjs';
import type { ReadonlyJSONObject } from '@rocicorp/zero';
import type { CanvasContentKeys } from './canvasKeys.js';
import { unavailable } from './unavailable.js';

/** An encrypted canvas content envelope. Never produced in this build. */
export type CanvasBlob = {
  _enc: 'v1';
  /** @deprecated always 1 and never read. Kept because stored blobs carry it. */
  keyVersion?: number;
  data: string;
  stateHash?: string;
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
export const canvasMarkedAad = (canvasId: string, id: number): string => `canvas-marked/v1|${canvasId}|${id}`;
export const canvasChunkAad = (canvasId: string): string => `canvas-chunk/v1|${canvasId}`;
/** Prefix of an encrypted canvas search chunk. */
export const CANVAS_CHUNK_PREFIX = 'CC:v1|';

export const isCanvasChunk = (v: unknown): v is string =>
  typeof v === 'string' && v.startsWith(CANVAS_CHUNK_PREFIX);

export const openCanvasChunk = async (_keys: CanvasContentKeys, _canvasId: string, _chunk: string): Promise<string> =>
  unavailable('openCanvasChunk');

export { canonicalBlocks } from '@xyne/transform/utils/canonicalBlocks';

export const isEncryptedBlob = (v: unknown): v is CanvasBlob =>
  typeof v === 'object' && v !== null && (v as { _enc?: unknown })._enc === 'v1';

const hex = (b: ArrayBuffer): string =>
  Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');

export async function sealBlob(_keys: CanvasContentKeys, _aad: string, _plaintext: string): Promise<CanvasBlob> {
  return unavailable('sealBlob');
}

export async function openBlob(_keys: CanvasContentKeys, _aad: string, _blob: CanvasBlob): Promise<string> {
  return unavailable('openBlob');
}

export async function contentHash(_keys: CanvasContentKeys, _json: string): Promise<string> {
  return unavailable('contentHash');
}

/** SHA-256 of the doc's snapshot: a state vector alone misses delete-only edits, a snapshot does not. */
export async function stateHash(doc: Y.Doc): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', Y.encodeSnapshot(Y.snapshot(doc)).slice()));
}

/** plaintext of a canvas blob. `blocks` is null in a markdown reply (`apply: "markdown"`). */
export interface CanvasDbContent {
  v: 1;
  blocks: unknown[] | null;
  markdown: string;
}

export async function sealCanvasContent(
  _keys: CanvasContentKeys,
  _canvasId: string,
  _blocks: unknown[],
  _markdown: string,
  _stateHash?: string,
): Promise<CanvasBlob> {
  return unavailable('sealCanvasContent');
}

export async function openCanvasContent(
  _keys: CanvasContentKeys,
  _canvasId: string,
  _blob: CanvasBlob,
): Promise<CanvasDbContent> {
  return unavailable('openCanvasContent');
}
