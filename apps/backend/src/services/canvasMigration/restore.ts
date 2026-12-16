import { isEncryptedBlob, stateHash } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { canvasRevConflict, canvasWorkspaceId, getCanvasMigrationBackup, hasCanvasMigrationBackup, readCanvasDocIdPage, restoreCanvasMigrationVersion, restoreCanvasRow } from '@/bypassAcl/canvasMigrationServices';
import { AppError } from '@/middleware/errorHandler';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { docOf, replaceBodyDiff } from '@xyne/transform/utils/canvas';
import { getServerEditor, YSWEET_XML_FRAGMENT, ysweetCloseSessions, ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { syncCanvasVersionObject } from '@/services/canvasVersions';
import { backupPath, readCanvasRow, type CanvasRow, type M1Done, type VersionRow } from './m1';

type Backup = Pick<CanvasRow, 'content' | 'isCollaborative'> & { versions: VersionRow[] };

// rev aside: restore writes the backed-up envelope on a new rev
const withoutRev = (c: unknown) => JSON.stringify(c && typeof c === 'object' && !Array.isArray(c) ? { ...c, rev: undefined } : c);

/**
 * The row content, isCollaborative and versions as backed up, while the row and the y-sweet doc are as M1 left them
 * (done.json). Edited since (or no done.json: M1 stopped half way, or a rerun over an older backup): only the versions
 * are restored, the content stays, and the canvas is listed in `conflicts`.
 * With userIds: one page of the canvases they created, M1 never backed up in `noBackup`.
 */
export async function restoreM1(opts: { canvasIds?: string[]; userIds?: string[]; cursor: string | null; limit: number; dryRun: boolean }) {
  const page = opts.userIds ? await readCanvasDocIdPage(opts.cursor, opts.limit, { userIds: opts.userIds }) : null;
  const restored: string[] = [];
  const conflicts: string[] = [];
  const noBackup: string[] = [];
  const failures: Array<{ canvasId: string; error: string }> = [];
  for (const canvasId of page ? page.rows.map(c => c.id) : (opts.canvasIds ?? [])) {
    try {
      const workspaceId = page?.workspaceId ?? (await canvasWorkspaceId(canvasId));
      const row = workspaceId ? await readCanvasRow(workspaceId, canvasId) : null;
      if (!row) throw new Error('no canvas row');
      if (!(await hasCanvasMigrationBackup(row.workspaceId, backupPath(canvasId, 'canvas-row.json')))) {
        noBackup.push(canvasId);
        continue;
      }
      const read = (file: Parameters<typeof backupPath>[1]) => getCanvasMigrationBackup(row.workspaceId, backupPath(canvasId, file));
      const backup = JSON.parse((await read('canvas-row.json')).toString('utf8')) as Backup;
      const state = new Uint8Array(await read('state.bin'));
      const done = await read('done.json').then((b) => JSON.parse(b.toString('utf8')) as M1Done, () => null);
      /** The rev to restore the row on, or null when a failed restore already wrote it: the retry finishes versions and doc. */
      const unchangedRev = async (): Promise<number | null> => {
        if (!done) throw canvasRevConflict();
        const current = await readCanvasRow(row.workspaceId, canvasId);
        // M1 changed the row, so a row equal to the backup is this restore's own write
        if (done.rev !== canvasContentRev(backup.content as never) && withoutRev(current?.content) === withoutRev(backup.content)) return null;
        // a browser edit changes only y-sweet, a server write both: both must be as M1 left them
        if (canvasContentRev(current?.content as never) !== done.rev || (await stateHash(docOf(await ysweetGetAsUpdate(canvasId)))) !== done.stateHash) throw canvasRevConflict();
        return done.rev;
      };
      const restoreVersions = async () => {
        // upsert: M1 deleted a version whose resealed hash clashed with another
        for (const v of backup.versions) {
          await syncCanvasVersionObject(row.workspaceId, canvasId, v.id, v.content);
          await restoreCanvasMigrationVersion(row.workspaceId, canvasId, v);
        }
      };
      try {
        await unchangedRev();
      } catch (error) {
        if (!(error instanceof AppError && error.code === 'CANVAS_REV_CONFLICT')) throw error;
        // edited after M1: its content is keyed and in use, so it stays
        if (!opts.dryRun) await withCanvasWriteLock(canvasId, restoreVersions);
        conflicts.push(canvasId);
        continue;
      }
      if (opts.dryRun) {
        restored.push(canvasId);
        continue;
      }
      await withCanvasWriteLock(canvasId, async () => {
        const rev = await unchangedRev();
        if (rev !== null) {
          const envelope = isEncryptedBlob(backup.content) || isCanvasMigrating(backup.content);
          const content = envelope ? { ...(backup.content as object), rev: rev + 1 } : backup.content;
          await restoreCanvasRow(row.workspaceId, canvasId, content, backup.isCollaborative, rev);
        }
        await restoreVersions();
        if (!Array.isArray(backup.content)) return;
        // pushing the old state back changes nothing (its items are deleted), so its blocks are written as new items
        const old = docOf(state);
        const blocks = (old.getXmlFragment(YSWEET_XML_FRAGMENT).length > 0 ? getServerEditor().yDocToBlocks(old, YSWEET_XML_FRAGMENT) : backup.content) as BlockNoteBlock[];
        await ysweetUpdateDoc(canvasId, replaceBodyDiff(await ysweetGetAsUpdate(canvasId), blocks));
        await ysweetCloseSessions([], [canvasId]);
      });
      restored.push(canvasId);
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANVAS_REV_CONFLICT') conflicts.push(canvasId);
      else failures.push({ canvasId, error: error instanceof AppError && error.code ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error) });
    }
  }
  const nextCursor = page?.nextCursor ?? null;
  return { dryRun: opts.dryRun, restored, conflicts, noBackup, failures, nextCursor, done: nextCursor === null };
}
