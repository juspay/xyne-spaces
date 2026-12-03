import { convertBlockNoteToMarkdown } from '@/services/canvasService';
import { blocksFromYSweetUpdate } from '@/utils/ysweetUtils';
import { TextStrategy } from '@/zero/vespa-injection/strategies/TextStrategy';

/** A canvas's search chunks from its BlockNote blocks, as canvases are indexed: markdown, then plain-text chunks. */
export async function canvasChunks(blocks: unknown, docId: string): Promise<string[]> {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return [];
  }
  const markdown = await convertBlockNoteToMarkdown(blocks);
  const parsed = await new TextStrategy().parse(Buffer.from(markdown), docId);
  return parsed.chunks;
}

/** The same from a canvas's Y-Sweet state (a plain Yjs update): what the transformer's `canvas` profile runs. */
export async function canvasChunksFromUpdate(update: Uint8Array, docId: string): Promise<string[]> {
  if (update.length === 0) {
    return canvasChunks([], docId);
  }
  const blocks = blocksFromYSweetUpdate(update);
  return canvasChunks(blocks, docId);
}
