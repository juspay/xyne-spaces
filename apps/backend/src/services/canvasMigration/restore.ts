import { Prisma } from '@prisma/client';
import { isEncryptedBlob, stateHash } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { canvasRevConflict, restoreCanvasRow } from '@/bypassAcl/canvasMigrationServices';
import { db } from '@/database/client';
import { AppError } from '@/middleware/errorHandler';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { replaceBlocksDiff, withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { getServerEditor, YSWEET_XML_FRAGMENT, ysweetCloseSessions, ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { backupPath, backupStore, docOf, inCanvasWorkspace, readCanvasRow, type CanvasRow, type M1Done, type VersionRow } from './m1';

type Backup = Pick<CanvasRow, 'content' | 'isCollaborative'> & { versions: VersionRow[] };

/**
 * The row content, isCollaborative and versions as backed up, only while the row and the y-sweet doc are as M1 left them
 * (done.json), else listed in `conflicts`. Without done.json M1 stopped half way: only a row still on its marker is restored.
 */
export async function restoreM1(opts: { canvasIds: string[]; dryRun: boolean }) {
  const restored: string[] = [];
  const conflicts: string[] = [];
  const failures: Array<{ canvasId: string; error: string }> = [];
  for (const canvasId of opts.canvasIds) {
    try {
      const row = await readCanvasRow(canvasId);
      if (!row) throw new Error('no canvas row');
      await inCanvasWorkspace(row.workspaceId, async () => {
        const s = backupStore();
        const backup = JSON.parse((await s.getFileBuffer(backupPath(canvasId, 'canvas-row.json'))).toString('utf8')) as Backup;
        const state = new Uint8Array(await s.getFileBuffer(backupPath(canvasId, 'state.bin')));
        const done = await s.getFileBuffer(backupPath(canvasId, 'done.json')).then((b) => JSON.parse(b.toString('utf8')) as M1Done, () => null);
        const unchangedRev = async () => {
          const current = await readCanvasRow(canvasId);
          if (!done) {
            if (!isCanvasMigrating(current?.content)) throw canvasRevConflict();
            return canvasContentRev(current?.content as never);
          }
          // a browser edit reaches y-sweet first and the row rev up to 5 s later: both must be as M1 left them
          if (canvasContentRev(current?.content as never) !== done.rev || (await stateHash(docOf(await ysweetGetAsUpdate(canvasId)))) !== done.stateHash) throw canvasRevConflict();
          return done.rev;
        };
        if (opts.dryRun) return void (await unchangedRev());
        await withCanvasWriteLock(canvasId, async () => {
          const rev = await unchangedRev();
          const envelope = isEncryptedBlob(backup.content) || isCanvasMigrating(backup.content);
          const content = envelope ? { ...(backup.content as object), rev: rev + 1 } : backup.content;
          await restoreCanvasRow(canvasId, content, backup.isCollaborative, rev);
          for (const v of backup.versions) {
            await db.canvasVersion.updateMany({ where: { id: v.id }, data: { content: v.content as Prisma.InputJsonValue, contentHash: v.contentHash } });
          }
          if (!Array.isArray(backup.content)) return;
          // pushing the old state back changes nothing (its items are deleted), so its blocks are written as new items
          const old = docOf(state);
          const blocks = (old.getXmlFragment(YSWEET_XML_FRAGMENT).length > 0 ? getServerEditor().yDocToBlocks(old, YSWEET_XML_FRAGMENT) : backup.content) as BlockNoteBlock[];
          const { diff } = await replaceBlocksDiff(canvasId, blocks);
          await ysweetUpdateDoc(canvasId, diff);
          await ysweetCloseSessions([], [canvasId]);
        });
      });
      restored.push(canvasId);
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANVAS_REV_CONFLICT') conflicts.push(canvasId);
      else failures.push({ canvasId, error: error instanceof AppError && error.code ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error) });
    }
  }
  return { dryRun: opts.dryRun, restored, conflicts, failures };
}
