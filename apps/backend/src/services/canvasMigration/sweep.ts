import { asSystem } from '@/bypassAcl/base';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { deleteCanvasVersions } from '@/services/canvasVersionStore';
import { getStorageService } from '@/services/storage';
import { logger } from '@/utils/logger';

// A save writes the object before its row, so a fresh object with no row may be a save in flight.
const MIN_AGE_MS = 60 * 60 * 1000;

/** Call after the canvas rows are gone. Never throws: the user's delete must not fail on GCS, the sweep removes what is left. */
export async function dropCanvasVersionObjects(canvasIds: string[]): Promise<void> {
  if (!config.gcs.canvasVersionsBucketName) return;
  await Promise.all(canvasIds.map(id => deleteCanvasVersions(id).catch(error =>
    logger.warn('[canvas-versions] could not delete the version objects of a deleted canvas', { canvasId: id, error }))));
}

/** Deletes objects whose canvas or version row no longer exists. */
export function sweepCanvasVersionObjects({ dryRun }: { dryRun: boolean }) {
  return asSystem(['Canvas', 'CanvasVersion'], 'canvas version orphan sweep spans every workspace', async () => {
    const bucket = config.gcs.canvasVersionsBucketName;
    // an empty name would list the default bucket
    if (!bucket) throw new Error('GCS_CANVAS_VERSIONS_BUCKET_NAME is not set');
    const s = getStorageService(bucket);
    const cutoff = Date.now() - MIN_AGE_MS;
    // the whole bucket is listed in memory: page it if the bucket grows past ~100k objects
    const objects = (await s.listFiles('')).filter(f => !f.updated || f.updated.getTime() < cutoff);
    const parsed = objects.map(f => {
      const [canvasId, file = ''] = f.name.split('/');
      return { name: f.name, canvasId, versionId: file.replace(/\.json$/, '') };
    });

    const liveCanvases = new Set<string>();
    const liveVersions = new Set<string>();
    for (let i = 0; i < parsed.length; i += 1000) {
      const chunk = parsed.slice(i, i + 1000);
      const [canvases, versions] = await Promise.all([
        db.canvas.findMany({ where: { id: { in: [...new Set(chunk.map(o => o.canvasId))] } }, select: { id: true } }),
        db.canvasVersion.findMany({ where: { id: { in: chunk.map(o => o.versionId) } }, select: { id: true } }),
      ]);
      canvases.forEach(c => liveCanvases.add(c.id));
      versions.forEach(v => liveVersions.add(v.id));
    }

    const orphans = parsed.filter(o => !liveCanvases.has(o.canvasId) || !liveVersions.has(o.versionId));
    const orphanCanvases = [...new Set(orphans.filter(o => !liveCanvases.has(o.canvasId)).map(o => o.canvasId))];
    let failed = 0;
    if (!dryRun) {
      for (const o of orphans) {
        await s.deleteFile(o.name).catch(error => {
          failed++;
          logger.warn('[canvas-versions] sweep could not delete an object', { name: o.name, error });
        });
      }
    }
    return { dryRun, scanned: objects.length, orphanObjects: orphans.length, orphanCanvases, failed };
  });
}
