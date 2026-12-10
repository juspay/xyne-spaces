import * as Y from 'yjs';
import { canvasKeysFor } from '../services/Canvas/contentCipherSocket';
import {
  canvasAnchorAad,
  isEncryptedBlob,
  sealBlob,
  type CanvasBlob,
} from '@xyne/shared/crypto/canvasBlob';

/** items the marker's state vector covers that are still alive, i.e. legacy plaintext. */
export function liveLegacyItems(doc: Y.Doc, legacySv: Uint8Array): Y.Item[] {
  const sv = Y.decodeStateVector(legacySv);
  const live: Y.Item[] = [];
  doc.store.clients.forEach((structs, client) => {
    const below = sv.get(client) ?? 0;
    for (const s of structs) {
      if (s.id.clock >= below) break;
      if (s instanceof Y.Item && !s.deleted) live.push(s);
    }
  });
  return live;
}

/**
 * re-inserts the document as fresh items and deletes every legacy item, in one transaction.
 * A same-content replaceBlocks keeps equal nodes, and with them their plaintext.
 */
export function rebuildWithoutLegacy(doc: Y.Doc, legacySv: Uint8Array): void {
  doc.transact(tr => {
    const fragment = doc.getXmlFragment('document-store');
    const fresh = fragment.toArray().map(node => node.clone()) as (Y.XmlElement | Y.XmlText)[];
    fragment.delete(0, fragment.length);
    fragment.insert(0, fresh);
    for (const item of liveLegacyItems(doc, legacySv)) item.delete(tr);
  });
  if (liveLegacyItems(doc, legacySv).length)
    throw new Error('Legacy plaintext is still in the canvas doc');
}

/** sealed, as a blob JSON string, for a keyed canvas. Fails rather than store plaintext. */
export async function anchorTextToStore(
  canvasId: string,
  threadId: string,
  text: string,
): Promise<string> {
  const keys = await canvasKeysFor(canvasId);
  return keys
    ? JSON.stringify(await sealBlob(keys, canvasAnchorAad(canvasId, threadId), text))
    : text;
}

export const parseSealedText = (text: string): CanvasBlob | null => {
  if (!text.startsWith('{')) return null;
  try {
    const v: unknown = JSON.parse(text);
    return isEncryptedBlob(v) ? v : null;
  } catch {
    return null;
  }
};

// per canvas: the open editor's debounced-write flush, and the DB writes in flight. A version copies
// the DB blob, so it waits for both; the editor may already be gone.
const writers = new Map<string, () => void>();
const inflight = new Map<string, Promise<void>>();

export function registerCanvasWriter(canvasId: string, flush: () => void): () => void {
  writers.set(canvasId, flush);
  return (): void => {
    if (writers.get(canvasId) === flush) writers.delete(canvasId);
  };
}

export function trackCanvasWrite<T>(canvasId: string, write: Promise<T>): Promise<T> {
  const settled = Promise.allSettled([inflight.get(canvasId), write]).then(() => undefined);
  inflight.set(canvasId, settled);
  void settled.then(() => {
    if (inflight.get(canvasId) === settled) inflight.delete(canvasId);
  });
  return write;
}

export async function settleCanvasWrite(canvasId: string): Promise<void> {
  writers.get(canvasId)?.();
  await inflight.get(canvasId);
}
