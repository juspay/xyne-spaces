import { Prisma } from '@prisma/client';
import { db, DatabaseClient } from '@/database/client';
import type { DbTx } from '@/database/db';
import type { UnreadableString } from '@xyne/spec';
import { isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { isEncryptedBlob, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { AppError } from '@/middleware/errorHandler';
import { asSystem, rawQuery, transaction } from './base';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';

/**
 * Resolves the workspace that owns a y-sweet doc, for its store key. Server writers and workers have
 * no session and no ambient workspace — the doc id is the only input — so the read runs as system:
 * under any workspace filter it would resolve to null for every caller.
 *
 * Also accepts a legacy viewAccessId/editAccessId: y-sweet docs created before XYNE-17290 are
 * keyed by one of those instead of the canonical canvas id, and both columns are globally
 * unique so the fallback is unambiguous. Without it those docs could never be written again —
 * no store key could be fetched and y-sweet refuses to write without one.
 */
/** A page of canvases by id across every workspace, for the store key backfill. */
export function listCanvasDocIds(cursor: string | null, take: number) {
  // async + await: a Prisma query runs when awaited, so it must be awaited inside the system scope.
  return asSystem(['Canvas'], 'y-sweet store key backfill: walks the canvases of every workspace', async () =>
    await db.canvas.findMany({
      where: cursor ? { id: { gt: cursor } } : {},
      orderBy: { id: 'asc' },
      take,
      select: { id: true, workspaceId: true, viewAccessId: true, editAccessId: true },
    }),
  );
}

export function resolveYSweetDocWorkspaceId(docId: string): Promise<string | null> {
  return asSystem(
    ['Canvas'],
    'y-sweet storage key: the doc id is the only input, so the owning workspace must be read before any scope exists',
    async () => {
      const canvas = await db.canvas.findUnique({
        where: { id: docId },
        select: { workspaceId: true },
      });
      if (canvas) return canvas.workspaceId;

      const legacy = await db.canvas.findFirst({
        where: { OR: [{ viewAccessId: docId }, { editAccessId: docId }] },
        select: { workspaceId: true },
      });
      return legacy?.workspaceId ?? null;
    },
  );
}

/** The org of a doc's workspace, to provision the workspace's canvas DEK. Runs as system for the same reason. */
export function resolveWorkspaceOrgId(workspaceId: string): Promise<string | null> {
  return asSystem(['Workspace'], 'canvas content key: provisioned for the doc workspace before any scope exists', async () => {
    const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { orgId: true } });
    return workspace?.orgId ?? null;
  });
}

/** A writer's view of the row: its workspace, the DB JSON (for `rev`) and whether it has its key. */
export function readCanvasRowForWrite(canvasId: string) {
  return asSystem(['Canvas', 'CanvasVersion'], 'canvas content writer: rev and key state before a write, access checked by the caller', async () =>
    await db.canvas.findUnique({
      where: { id: canvasId },
      select: { workspaceId: true, content: true, isCollaborative: true, _count: { select: { versions: true } } },
    }),
  );
}

/** isCanvasContentKeyed by JSON path filters, so only a migrating canvas loads its content (for `legacySv`). */
export function readCanvasKeyState(canvasId: string): Promise<{ workspaceId: string; keyed: boolean; legacySv: string | null } | null> {
  const marked = (key: '_enc' | '_migrating') => ({ id: canvasId, content: { path: [key], equals: 'v1' } });
  return asSystem(['Canvas'], 'canvas key state for a ticket, access checked by the caller', async () => {
    const [row, encrypted, migrating] = await Promise.all([
      db.canvas.findUnique({ where: { id: canvasId }, select: { workspaceId: true } }),
      db.canvas.count({ where: marked('_enc') }),
      db.canvas.findFirst({ where: marked('_migrating'), select: { content: true } }),
    ]);
    if (!row) return null;
    const legacySv = (migrating?.content as { legacySv?: unknown } | undefined)?.legacySv;
    return { workspaceId: row.workspaceId, keyed: encrypted > 0 || !!migrating, legacySv: typeof legacySv === 'string' ? legacySv : null };
  });
}

/** what the backend writes to `canvases.content`: a stored shape, or its own typed blocks. */
export type CanvasContentWrite = CanvasStoredContent | BlockNoteBlock[];

export const isCanvasRevConflict = (error: unknown): boolean => error instanceof AppError && error.code === 'CANVAS_REV_CONFLICT';

/**
 * The DB JSON write, landing only while the stored `rev` is `baseRev` (plain blocks are 0),
 * else 409 `CANVAS_REV_CONFLICT`. Plain content never lands on a blob or a migration marker.
 */
export async function writeCanvasRowContent(canvasId: string, content: CanvasContentWrite, baseRev: number, client?: DbTx): Promise<void> {
  const allowedOnKeyed = isEncryptedBlob(content) || isCanvasMigrating(content);
  // Raw on purpose: one conditional UPDATE is re-checked under the row lock. Prisma's updateMany filters in a
  // separate SELECT and updates by id, so racing writers on the same rev all win and edits are lost.
  const count = await rawQuery(['Canvas'], 'canvas content writer: conditional DB JSON write on rev, access checked by the caller', () =>
    (client ?? DatabaseClient.getInstance()).$executeRaw`
      -- unreadable-raw-sql-ok: canvases.content is not a sealed column (Canvas seals only title)
      UPDATE "canvases"
      SET "content" = ${JSON.stringify(content)}::jsonb,
          "updatedAt" = NOW()
      WHERE "id" = ${canvasId}
        AND COALESCE(CASE WHEN jsonb_typeof("content"->'rev') = 'number' THEN ("content"->>'rev')::int END, 0) = ${baseRev}
        AND (${allowedOnKeyed}::boolean OR ("content"->>'_enc' IS NULL AND "content"->>'_migrating' IS NULL))`,
  );
  if (count !== 1) throw new AppError('The canvas content changed; read it again and retry', 409, 'CANVAS_REV_CONFLICT');
}

/** The DB JSON on `baseRev` and other fields of the row, in one transaction. */
/** `title` may be sealed (an UnreadableString): the unreadable layer unwraps it on write. */
export function writeCanvasEdit(
  canvasId: string,
  content: CanvasContentWrite,
  baseRev: number,
  data: Omit<Prisma.CanvasUpdateInput, 'title'> & { title?: string | UnreadableString },
): Promise<void> {
  return DatabaseClient.getInstance().$transaction(async (tx) => {
    await writeCanvasRowContent(canvasId, content, baseRev, tx);
    await tx.canvas.update({ where: { id: canvasId }, data: data as Prisma.CanvasUpdateInput });
  });
}

/** Undoes createCanvasForUser when the new canvas got no key: it would otherwise open as plaintext. */
export async function deleteCreatedCanvas(canvasId: string): Promise<void> {
  await transaction(['Canvas', 'ConnectGroup', 'CanvasParticipant'], 'undo a canvas create whose key failed: the three rows go together', DatabaseClient.getInstance(), async (tx) => {
    await tx.canvasParticipant.deleteMany({ where: { canvasId } });
    await tx.connectGroup.deleteMany({ where: { entityType: 'CANVAS', entityId: canvasId } });
    await tx.canvas.deleteMany({ where: { id: canvasId } });
  });
  // the create queued a delayed feed: a delete job removes it.
  await vespaQueue.addJob({ schema: fileSchema, docId: canvasId, jobType: 'delete', app: SubApp.CANVAS });
}
