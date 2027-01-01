import type { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { SYSTEM_USER_ID } from '@/database/tenant/context';
import { AppError } from '@/middleware/errorHandler';
import { getEncryptionProvider } from '@/services/encryption';
import type { ComposeCanvasInput, ComposeCanvasItem } from '@/services/encryption/types';
import { inWorkspace, type TableName } from './base';
import { listWorkspaceIds } from './tenantUtils';

// array_contains [] compiles to `@> '[]' AND jsonb_typeof = 'array'`: plain blocks only.
const plainBlocks = { array_contains: [] } satisfies Prisma.JsonFilter;

// no ids: every canvas
const byCreator = (userIds?: string[]) => (userIds ? { createdBy: { in: userIds } } : {}) satisfies Prisma.CanvasWhereInput;

const WALK_REASON = 'canvas migration: one workspace at a time, admin checked by the route';
const sortedWorkspaceIds = async () => (await listWorkspaceIds()).sort();

/** `fn` in every workspace's scope. Throws on any workspace: a skipped one would read as done to the status gates and the sweep. */
async function inEveryWorkspace<T>(tables: TableName[], fn: () => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (const workspaceId of await sortedWorkspaceIds()) out.push(await inWorkspace(tables, WALK_REASON, inCanvasWorkspace(workspaceId), fn));
  return out;
}

/** A migration cursor: `<workspaceId>:<last id done>`, workspaces in id order. */
export function migrationCursor(workspaceId: string, lastId: string | null): string {
  return `${workspaceId}:${lastId ?? ''}`;
}

/**
 * One page of one workspace, walking workspaces in id order; empty workspaces are passed over. `nextCursor` is null after the
 * last workspace. `read` runs in the workspace's scope with the last id done there (null: from its start).
 */
async function workspacePage<T extends { id: string }>(
  tables: TableName[],
  cursor: string | null,
  take: number,
  read: (after: string | null) => Promise<T[]>,
): Promise<{ workspaceId: string | null; rows: T[]; nextCursor: string | null }> {
  if (cursor && !cursor.includes(':')) throw new AppError('cursor must be a nextCursor from this endpoint: <workspaceId>:<id>', 400, 'BAD_CURSOR');
  const ids = await sortedWorkspaceIds();
  const [from, after] = cursor ? [cursor.slice(0, cursor.indexOf(':')), cursor.slice(cursor.indexOf(':') + 1) || null] : [ids[0], null];
  let i = ids.findIndex(id => id >= from!);
  let last = i >= 0 && ids[i] === from ? after : null;
  for (; i >= 0 && i < ids.length; i++, last = null) {
    const workspaceId = ids[i]!;
    const rows = await inWorkspace(tables, WALK_REASON, inCanvasWorkspace(workspaceId), () => read(last));
    if (rows.length === 0) continue;
    const next = rows.length < take ? ids[i + 1] : workspaceId;
    return { workspaceId, rows, nextCursor: next === undefined ? null : migrationCursor(next, next === workspaceId ? rows.at(-1)!.id : null) };
  }
  return { workspaceId: null, rows: [], nextCursor: null };
}

/** M1 work left in every workspace (counted per workspace), or in the canvases these users created. L4 is total minus sealed: a `NOT path` filter drops rows without the key. */
export async function countCanvasMigrationLeft(userIds?: string[]) {
  const per = await inEveryWorkspace(['Canvas', 'CanvasVersion'], async () => {
    const c = byCreator(userIds);
    const [canvases, L1, L2, L3, versions, sealed, L5] = await Promise.all([
      db.canvas.count({ where: c }),
      db.canvas.count({ where: { ...c, content: plainBlocks, isCollaborative: true } }),
      db.canvas.count({ where: { ...c, content: { path: ['_migrating'], equals: 'v1' } } }),
      db.canvas.count({ where: { ...c, content: plainBlocks, isCollaborative: false } }),
      db.canvasVersion.count({ where: { canvas: { is: c } } }),
      db.canvasVersion.count({ where: { canvas: { is: c }, content: { path: ['_enc'], equals: 'v1' } } }),
      db.canvas.count({ where: { ...c, AND: [{ content: { path: ['_enc'], equals: 'v1' } }, { content: { path: ['apply'], equals: 'markdown' } }] } }),
    ]);
    return { canvases, L1, L2, L3, L4: versions - sealed, L5 };
  });
  const sum = (k: keyof (typeof per)[number]) => per.reduce((n, w) => n + w[k], 0);
  return { canvases: sum('canvases'), L1: sum('L1'), L2: sum('L2'), L3: sum('L3'), L4: sum('L4'), L5: sum('L5') };
}

// one canvas of M1, in the canvas's workspace: its versions
const M1_REASON = 'canvas migration M1: one canvas, admin checked by the route';
const inCanvasWorkspace = (workspaceId: string) => ({ userId: SYSTEM_USER_ID, workspaceId, auditUserId: null });

/**
 * M1's canvas compose, in the canvas's own workspace: the admin's request is in another one, and the
 * encryption call is made in the canvas's.
 */
export function composeMigrationCanvas<T extends ComposeCanvasItem>(input: ComposeCanvasInput<T>) {
  return inWorkspace(['Canvas'], M1_REASON, inCanvasWorkspace(input.workspaceId), async () => await getEncryptionProvider().composeCanvas(input));
}

export function readCanvasMigrationVersions(workspaceId: string, canvasId: string) {
  return inWorkspace(['CanvasVersion'], M1_REASON, inCanvasWorkspace(workspaceId), async () =>
    await db.canvasVersion.findMany({
      where: { canvasId },
      select: { id: true, name: true, content: true, contentHash: true, createdBy: true, canvasConnectId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

export function resealCanvasMigrationVersion(workspaceId: string, versionId: string, content: Prisma.InputJsonValue, contentHash: string): Promise<void> {
  return inWorkspace(['CanvasVersion'], M1_REASON, inCanvasWorkspace(workspaceId), async () => {
    await db.canvasVersion.update({ where: { id: versionId }, data: { content, contentHash } });
  });
}

export function deleteCanvasMigrationVersion(workspaceId: string, versionId: string): Promise<void> {
  return inWorkspace(['CanvasVersion'], M1_REASON, inCanvasWorkspace(workspaceId), async () => {
    await db.canvasVersion.delete({ where: { id: versionId } });
  });
}

export function readCanvasMigrationRow(workspaceId: string, canvasId: string) {
  return inWorkspace(['Canvas'], M1_REASON, inCanvasWorkspace(workspaceId), async () =>
    await db.canvas.findUnique({
      where: { id: canvasId },
      select: { id: true, workspaceId: true, content: true, isCollaborative: true, lastEditedAt: true, updatedAt: true },
    }),
  );
}

/** A page of canvases by id with every doc id they may have (legacy view/edit access ids), for the store key repair. */
export function readCanvasDocIdPage(cursor: string | null, take: number, only: { canvasIds?: string[]; userIds?: string[] } = {}) {
  return workspacePage(['Canvas'], cursor, take, async after =>
    await db.canvas.findMany({
      where: { AND: [after ? { id: { gt: after } } : {}, only.canvasIds ? { id: { in: only.canvasIds } } : {}, byCreator(only.userIds)] },
      orderBy: { id: 'asc' },
      take,
      select: { id: true, workspaceId: true, viewAccessId: true, editAccessId: true },
    }),
  );
}

export function readCanvasMigrationPage(cursor: string | null, take: number, userIds?: string[]) {
  return workspacePage(['Canvas'], cursor, take, async after =>
    await db.canvas.findMany({ where: { ...byCreator(userIds), ...(after ? { id: { gt: after } } : {}) }, select: { id: true }, orderBy: { id: 'asc' }, take }),
  );
}

/** One page of version rows by id, one workspace at a time. No DB FK: rows of a canvas already deleted are only counted, and left out with `userIds`. */
export async function readCanvasVersionMigrationPage(cursor: string | null, take: number, userIds?: string[]) {
  const { workspaceId, rows: page, nextCursor } = await workspacePage(['CanvasVersion', 'Canvas'], cursor, take, async after =>
    await db.canvasVersion.findMany({
      where: { ...(userIds ? { canvas: { is: byCreator(userIds) } } : {}), ...(after ? { id: { gt: after } } : {}) },
      select: { id: true }, orderBy: { id: 'asc' },
      take,
    }),
  );
  const rows = workspaceId
    ? await inWorkspace(['CanvasVersion', 'Canvas'], WALK_REASON, inCanvasWorkspace(workspaceId), async () =>
        await db.canvasVersion.findMany({
          where: { id: { in: page.map(r => r.id) }, canvas: { is: {} } },
          select: { id: true, canvasId: true, workspaceId: true, content: true },
          orderBy: { id: 'asc' },
        }),
      )
    : [];
  return { rows, scanned: page.length, nextCursor };
}

/** With `userIds`, orphan rows have no creator: left out, `orphanRows` is 0. */
export async function countCanvasVersionsM2(userIds?: string[]) {
  const per = await inEveryWorkspace(['CanvasVersion', 'Canvas'], async () => {
    const own = userIds ? { canvas: { is: byCreator(userIds) } } : {};
    const [total, orphanRows, sealedRows] = await Promise.all([
      db.canvasVersion.count({ where: own }),
      userIds ? 0 : db.canvasVersion.count({ where: { canvas: { isNot: {} } } }),
      db.canvasVersion.findMany({ where: { content: { path: ['_enc'], equals: 'v1' }, canvas: { is: byCreator(userIds) } }, select: { id: true } }),
    ]);
    return { total, orphanRows, sealedRows };
  });
  return {
    total: per.reduce((n, w) => n + w.total, 0),
    orphanRows: per.reduce((n, w) => n + w.orphanRows, 0),
    sealedRows: per.flatMap(w => w.sealedRows),
  };
}

/** Which of these canvas and version ids still have a row in any workspace: the version object sweep. */
export async function findLiveCanvasVersionIds(canvasIds: string[], versionIds: string[]) {
  const per = await inEveryWorkspace(['Canvas', 'CanvasVersion'], async () => {
    const [canvases, versions] = await Promise.all([
      db.canvas.findMany({ where: { id: { in: canvasIds } }, select: { id: true } }),
      db.canvasVersion.findMany({ where: { id: { in: versionIds } }, select: { id: true } }),
    ]);
    return { canvases: canvases.map(c => c.id), versions: versions.map(v => v.id) };
  });
  return { canvases: per.flatMap(w => w.canvases), versions: per.flatMap(w => w.versions) };
}
