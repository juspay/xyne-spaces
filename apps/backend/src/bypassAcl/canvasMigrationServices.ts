import type { Prisma } from '@prisma/client';
import { canvasContentRev } from '@xyne/shared/zero/mutators';
import { DatabaseClient, db } from '@/database/client';
import { AppError } from '@/middleware/errorHandler';
import { asSystem, transaction } from './base';

// array_contains [] compiles to `@> '[]' AND jsonb_typeof = 'array'`: plain blocks only.
const plainBlocks = { array_contains: [] } satisfies Prisma.JsonFilter;

/** M1 work left in every workspace. L4 is total minus v2: a `NOT path` filter drops rows without the key. */
export function countCanvasMigrationLeft() {
  return asSystem(['Canvas', 'CanvasVersion'], 'canvas migration M1 status: counts across every workspace', async () => {
    const [canvases, L1, L2, L3, versions, v2, L5] = await Promise.all([
      db.canvas.count(),
      db.canvas.count({ where: { content: plainBlocks, isCollaborative: true } }),
      db.canvas.count({ where: { content: { path: ['_migrating'], equals: 'v1' } } }),
      db.canvas.count({ where: { content: plainBlocks, isCollaborative: false } }),
      db.canvasVersion.count({ where: { canvas: { is: {} } } }),
      db.canvasVersion.count({ where: { canvas: { is: {} }, content: { path: ['v'], equals: 2 } } }),
      db.canvas.count({ where: { AND: [{ content: { path: ['_enc'], equals: 'v1' } }, { content: { path: ['apply'], equals: 'markdown' } }] } }),
    ]);
    return { canvases, L1, L2, L3, L4: versions - v2, L5 };
  });
}

/** The M1 undo: the backed-up content, only while the row is still at `rev`. Any write since bumps updatedAt. */
export function restoreCanvasRow(canvasId: string, content: unknown, isCollaborative: boolean, rev: number): Promise<void> {
  return transaction(['Canvas'], 'canvas migration M1 restore: the backed-up row on the current rev', DatabaseClient.getInstance(), async (tx) => {
    const row = await tx.canvas.findUnique({ where: { id: canvasId }, select: { content: true, updatedAt: true } });
    if (!row || canvasContentRev(row.content as never) !== rev) throw canvasRevConflict();
    const { count } = await tx.canvas.updateMany({
      where: { id: canvasId, updatedAt: row.updatedAt },
      data: { content: content as Prisma.InputJsonValue, isCollaborative },
    });
    if (count !== 1) throw canvasRevConflict();
  });
}

export const canvasRevConflict = () => new AppError('The canvas content changed; read it again and retry', 409, 'CANVAS_REV_CONFLICT');
