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
