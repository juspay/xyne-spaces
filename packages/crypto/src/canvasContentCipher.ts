import type * as Y from 'yjs';
import type { CanvasContentKeys } from './canvasKeys.js';
import { unavailable } from './unavailable.js';

/** Encrypts and decrypts a canvas's Yjs updates under its content key. */
export interface CanvasContentCipher {
  encryptUpdate: (update: Uint8Array) => Promise<Uint8Array>;
  decryptUpdate: (update: Uint8Array) => Promise<Uint8Array>;
  keys: CanvasContentKeys;
  legacySv: Uint8Array | undefined;
}

// No cipher can be made in this build, so none is ever registered.

export const rememberCanvasCipher = (_docId: string, _holder: object, _cipher: CanvasContentCipher): void => {};

export const canvasCipherFor = (_docId: string): CanvasContentCipher | undefined => undefined;

export const forgetCanvasCipher = (_docId: string, _holder: object): void => {};

export async function makeCanvasContentCipher(
  _keys: CanvasContentKeys,
  _legacySv?: Uint8Array,
): Promise<CanvasContentCipher> {
  return unavailable('makeCanvasContentCipher');
}

export async function rewriteUpdate(
  _update: Uint8Array,
  _fn: (item: Y.Item) => Promise<void>,
): Promise<Uint8Array> {
  return unavailable('rewriteUpdate');
}

export async function rewriteSyncMessage(
  _msg: Uint8Array<ArrayBuffer>,
  _fn: (update: Uint8Array) => Promise<Uint8Array>,
): Promise<Uint8Array<ArrayBuffer>> {
  return unavailable('rewriteSyncMessage');
}
