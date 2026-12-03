import { Prisma } from '@prisma/client';
import { db, DatabaseClient } from '@/database/client';
import { isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { isEncryptedBlob, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { AppError } from '@/middleware/errorHandler';
import { asSystem, rawQuery } from './base';

/**
 * Resolves the workspace that owns a y-sweet doc. The storage-key route has no session and no
 * ambient workspace — the doc id is the only input — so the read runs as system: under any
 * workspace filter it would resolve to null for every caller.
 *
 * Also accepts a legacy viewAccessId/editAccessId: y-sweet docs created before XYNE-17290 are
 * keyed by one of those instead of the canonical canvas id, and both columns are globally
 * unique so the fallback is unambiguous. Without it those docs could never be written again —
 * the key request would 404 and y-sweet refuses to fall back to an unencrypted write.
 */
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
  return asSystem(['Canvas', 'CanvasVersion'], 'canvas content writer: rev and key state before a write, access checked by the caller', () =>
    db.canvas.findUnique({
      where: { id: canvasId },
      select: { workspaceId: true, content: true, metadata: true, _count: { select: { versions: true } } },
    }),
  );
}

const keyedMetadata = Prisma.sql`(CASE WHEN jsonb_typeof("metadata") = 'object' THEN "metadata" ELSE '{}'::jsonb END) || '{"contentKeyed":true}'::jsonb`;

/** what the backend writes to `canvases.content`: a stored shape, or its own typed blocks. */
export type CanvasContentWrite = CanvasStoredContent | BlockNoteBlock[];

export const isCanvasRevConflict = (error: unknown): boolean => error instanceof AppError && error.code === 'CANVAS_REV_CONFLICT';

/**
 * The DB JSON write, landing only while the stored `rev` is `baseRev` (plain blocks are 0),
 * else 409 `CANVAS_REV_CONFLICT`. A blob also sets `metadata.contentKeyed`; plain content never
 * lands on a keyed row.
 */
export async function writeCanvasRowContent(canvasId: string, content: CanvasContentWrite, baseRev: number, client?: Prisma.TransactionClient): Promise<void> {
  const keyed = isEncryptedBlob(content);
  // The migration marker stays on a row that got its key mid-migration.
  const allowedOnKeyed = keyed || isCanvasMigrating(content);
  const count = await rawQuery(['Canvas'], 'canvas content writer: conditional DB JSON write on rev, access checked by the caller', () =>
    (client ?? DatabaseClient.getInstance()).$executeRaw`
      UPDATE "canvases"
      SET "content" = ${JSON.stringify(content)}::jsonb,
          "metadata" = CASE WHEN ${keyed}::boolean THEN ${keyedMetadata} ELSE "metadata" END,
          "updatedAt" = NOW()
      WHERE "id" = ${canvasId}
        AND COALESCE(CASE WHEN jsonb_typeof("content"->'rev') = 'number' THEN ("content"->>'rev')::int END, 0) = ${baseRev}
        AND (${allowedOnKeyed}::boolean OR "metadata"->>'contentKeyed' IS DISTINCT FROM 'true')`,
  );
  if (count !== 1) throw new AppError('The canvas content changed; read it again and retry', 409, 'CANVAS_REV_CONFLICT');
}

/** The DB JSON on `baseRev` and other fields of the row, in one transaction. */
export function writeCanvasEdit(canvasId: string, content: CanvasContentWrite, baseRev: number, data: Prisma.CanvasUpdateInput): Promise<void> {
  return DatabaseClient.getInstance().$transaction(async (tx) => {
    await writeCanvasRowContent(canvasId, content, baseRev, tx);
    await tx.canvas.update({ where: { id: canvasId }, data });
  });
}

/** Enc made this canvas's key. Set before any content needs it, so every plaintext guard sees it. */
export function markCanvasContentKeyed(canvasId: string): Promise<number> {
  return rawQuery(['Canvas'], 'canvas content key: merge one metadata key, so a concurrent metadata write is kept', () =>
    DatabaseClient.getInstance().$executeRaw`UPDATE "canvases" SET "metadata" = ${keyedMetadata} WHERE "id" = ${canvasId}`,
  );
}
