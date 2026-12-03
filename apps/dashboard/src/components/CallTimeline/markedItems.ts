import { useEffect, useState } from 'react';
import type { CanvasContentKeys } from '@xyne/shared/crypto/canvasKeys';
import { canvasMarkedAad, isEncryptedBlob, openBlob } from '@xyne/shared/crypto/canvasBlob';
import { canvasKeysFor } from '../../services/Canvas/contentCipherSocket';

/**
 * Call.markedItems holds three kinds of entry in one array: `decision` and `action`
 * are extracted by the post-call summary pipeline, `moment` is flagged by the user
 * during the recording. The column is untyped JSON on the client, so every field is
 * checked before use.
 */

export type MarkedItemType = 'decision' | 'action' | 'moment';

export interface MarkedItem {
  type: MarkedItemType;
  /** One-line description; empty for moments marked before any transcript line. */
  text: string;
  /** Offset into the recording, measured from the first transcript line. */
  timestampSeconds: number;
}

const MARKED_ITEM_TYPES = new Set<string>(['decision', 'action', 'moment']);

const isMarkedItem = (item: unknown): item is MarkedItem => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;

  const candidate = item as { type?: unknown; text?: unknown; timestampSeconds?: unknown };
  return (
    typeof candidate.type === 'string' &&
    MARKED_ITEM_TYPES.has(candidate.type) &&
    typeof candidate.timestampSeconds === 'number'
  );
};

const validItems = (markedItems: unknown[] | undefined): MarkedItem[] =>
  Array.isArray(markedItems)
    ? markedItems
        .filter(isMarkedItem)
        .sort((left, right) => left.timestampSeconds - right.timestampSeconds)
    : [];

/** Valid entries in chronological order; anything unrecognised is dropped. Sealed text reads ''. */
export function parseMarkedItems(markedItems: unknown[] | undefined): MarkedItem[] {
  return validItems(markedItems).map(item => ({
    type: item.type,
    text: typeof item.text === 'string' ? item.text : '',
    timestampSeconds: item.timestampSeconds,
  }));
}

/** a generated item's text is sealed with its summary canvas key; '' when it cannot be opened. */
async function openMarkedItems(markedItems: unknown[] | undefined): Promise<MarkedItem[]> {
  const keys = new Map<string, Promise<CanvasContentKeys | null>>();
  return Promise.all(
    validItems(markedItems).map(async item => {
      const { text, canvasId, id } = item as { text: unknown; canvasId?: unknown; id?: unknown };
      let opened = typeof text === 'string' ? text : '';
      if (isEncryptedBlob(text) && typeof canvasId === 'string' && typeof id === 'number') {
        if (!keys.has(canvasId))
          keys.set(
            canvasId,
            canvasKeysFor(canvasId).catch(() => null),
          );
        const canvasKeys = await keys.get(canvasId);
        opened = canvasKeys
          ? await openBlob(canvasKeys, canvasMarkedAad(canvasId, id), text).catch(() => '')
          : '';
      }
      return { type: item.type, text: opened, timestampSeconds: item.timestampSeconds };
    }),
  );
}

/** parseMarkedItems with sealed texts opened. */
export function useMarkedItems(markedItems: unknown[] | undefined): MarkedItem[] {
  const [items, setItems] = useState(() => parseMarkedItems(markedItems));
  useEffect(() => {
    let live = true;
    void openMarkedItems(markedItems).then(opened => live && setItems(opened));
    return (): void => {
      live = false;
    };
  }, [markedItems]);
  return items;
}
