import type { ReadonlyJSONValue } from '@rocicorp/zero';
import type { CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import { AppError } from '@/middleware/errorHandler';
import { convertBlockNoteToMarkdown } from '@/services/canvasService';
import { keyNewCanvas, readCanvasContent, withCanvasWriteLock, writeCanvasContent, type WrittenCanvas } from '@/utils/canvasContentWriter';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { isCanvasRevConflict } from '@/bypassAcl/ysweetServices';

const writeFailed = () => new Error('Canvas collaboration write failed. Retry the artifact update.');

/**
 * Edit of an existing canvas: Y-Sweet through Enc first, then `commit` stores
 * `written.content` (blob or legacy blocks) with its SDLC rows in one transaction.
 */
export async function writeCanvasThenCommit<T>(
  canvasId: string,
  blocks: BlockNoteBlock[],
  commit: (written: WrittenCanvas) => Promise<T>,
  opts: { workspaceId?: string } = {},
): Promise<T> {
  // `commit` writes on `written.baseRev`; a newer DB write in between means build again.
  for (let attempt = 1; ; attempt++) {
    try {
      // the commit inside the same lock: another server write between push and commit would split doc and DB.
      return await withCanvasWriteLock(canvasId, async () => {
        const written = await writeCanvasContent(canvasId, blocks, { dbWrite: false, locked: true, ...opts });
        if (!written) throw writeFailed();
        return commit(written);
      });
    } catch (error) {
      if (!isCanvasRevConflict(error) || attempt === 3) throw error;
    }
  }
}

/**
 * New canvas: the row commits first, with `content: []` (Y-Sweet needs the row for the doc's store
 * key), then the content goes to Y-Sweet and the DB JSON.
 */
export async function commitThenWriteCanvas<T>(
  commit: () => Promise<{ artifact: T; canvasId: string }>,
  blocks: BlockNoteBlock[],
): Promise<{ artifact: T; written: WrittenCanvas }> {
  const { artifact, canvasId } = await commit();
  await keyNewCanvas(canvasId);
  const written = await writeCanvasContent(canvasId, blocks);
  if (!written) throw writeFailed();
  return { artifact, written };
}

/** Section edits need the text: a keyed canvas is edited by claw-auth instead. */
export async function readCanvasMarkdown(canvas: { id: string; content: CanvasStoredContent | ReadonlyJSONValue }): Promise<string> {
  const content = await readCanvasContent({ ...canvas, isCollaborative: true });
  if (content.encrypted) throw new AppError('Edit sections of an encrypted canvas through claw-auth', 409, 'CANVAS_ENCRYPTED');
  return convertBlockNoteToMarkdown(content.blocks);
}
