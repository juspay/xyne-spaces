import { isEncryptedBlob, stateHash } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { canvasRevConflict, getCanvasMigrationBackup, restoreCanvasMigrationVersion, restoreCanvasRow } from '@/bypassAcl/canvasMigrationServices';
import { AppError } from '@/middleware/errorHandler';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { replaceBlocksDiff, withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { getServerEditor, YSWEET_XML_FRAGMENT, ysweetCloseSessions, ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { backupPath, docOf, readCanvasRow, type CanvasRow, type M1Done, type VersionRow } from './m1';

type Backup = Pick<CanvasRow, 'content' | 'isCollaborative'> & { versions: VersionRow[] };

// rev aside: restore writes the backed-up envelope on a new rev
const withoutRev = (c: unknown) => JSON.stringify(c && typeof c === 'object' && !Array.isArray(c) ? { ...c, rev: undefined } : c);

/**
 * The row content, isCollaborative and versions as backed up, only while the row and the y-sweet doc are as M1 left them
 * (done.json), else listed in `conflicts`. No done.json (M1 stopped half way, or a rerun over an older backup): conflict.
 */
export async function restoreM1(opts: { canvasIds: string[]; dryRun: boolean }) {
  const restored: string[] = [];
  const conflicts: string[] = [];
  const failures: Array<{ canvasId: string; error: string }> = [];
  for (const canvasId of opts.canvasIds) {
    try {
      const row = await readCanvasRow(canvasId);
      if (!row) throw new Error('no canvas row');
      const read = (file: Parameters<typeof backupPath>[1]) => getCanvasMigrationBackup(row.workspaceId, backupPath(canvasId, file));
      const backup = JSON.parse((await read('canvas-row.json')).toString('utf8')) as Backup;
      const state = new Uint8Array(await read('state.bin'));
      const done = await read('done.json').then((b) => JSON.parse(b.toString('utf8')) as M1Done, () => null);
      /** The rev to restore the row on, or null when a failed restore already wrote it: the retry finishes versions and doc. */
      const unchangedRev = async (): Promise<number | null> => {
        if (!done) throw canvasRevConflict();
        const current = await readCanvasRow(canvasId);
        // M1 changed the row, so a row equal to the backup is this restore's own write
        if (done.rev !== canvasContentRev(backup.content as never) && withoutRev(current?.content) === withoutRev(backup.content)) return null;
        // a browser edit reaches y-sweet first and the row rev up to 5 s later: both must be as M1 left them
        if (canvasContentRev(current?.content as never) !== done.rev || (await stateHash(docOf(await ysweetGetAsUpdate(canvasId)))) !== done.stateHash) throw canvasRevConflict();
        return done.rev;
      };
      if (opts.dryRun) {
        await unchangedRev();
        restored.push(canvasId);
        continue;
      }
      await withCanvasWriteLock(canvasId, async () => {
        const rev = await unchangedRev();
        if (rev !== null) {
          const envelope = isEncryptedBlob(backup.content) || isCanvasMigrating(backup.content);
          const content = envelope ? { ...(backup.content as object), rev: rev + 1 } : backup.content;
          await restoreCanvasRow(canvasId, content, backup.isCollaborative, rev);
        }
        // upsert: M1 deleted a version whose resealed hash clashed with another
        for (const v of backup.versions) await restoreCanvasMigrationVersion(row.workspaceId, canvasId, v);
        if (!Array.isArray(backup.content)) return;
        // pushing the old state back changes nothing (its items are deleted), so its blocks are written as new items
        const old = docOf(state);
        const blocks = (old.getXmlFragment(YSWEET_XML_FRAGMENT).length > 0 ? getServerEditor().yDocToBlocks(old, YSWEET_XML_FRAGMENT) : backup.content) as BlockNoteBlock[];
        const { diff } = await replaceBlocksDiff(canvasId, blocks);
        await ysweetUpdateDoc(canvasId, diff);
        await ysweetCloseSessions([], [canvasId]);
      });
      restored.push(canvasId);
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANVAS_REV_CONFLICT') conflicts.push(canvasId);
      else failures.push({ canvasId, error: error instanceof AppError && error.code ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error) });
    }
  }
  return { dryRun: opts.dryRun, restored, conflicts, failures };
}
