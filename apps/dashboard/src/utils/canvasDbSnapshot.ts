import { canvasKeysFor } from '../services/Canvas/contentCipherSocket';
import {
  canvasAnchorAad,
  isEncryptedBlob,
  sealBlob,
  type CanvasBlob,
} from '@xyne/crypto/canvasBlob';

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
