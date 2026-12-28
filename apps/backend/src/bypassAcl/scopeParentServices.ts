import type { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { asSystem } from './base';

type WorkspaceRowDelegate = {
  findUnique(args: { where: Record<string, string>; select: { workspaceId: true } }): Promise<{ workspaceId: string | null } | null>;
};

/**
 * The workspace the row of `model` whose primary key `idField` is `id` is in, or null when there is no such row. Read as system: the
 * question is asked before the work is scoped (to check that the work's parent is in the
 * workspace it is being queued from), so the row may be in another workspace than the ambient one.
 * Only the row's workspaceId is read.
 */
export async function findWorkspaceOfRow(model: Prisma.ModelName, idField: string, id: string): Promise<string | null> {
  const key = model.charAt(0).toLowerCase() + model.slice(1);
  const delegate = (db as unknown as Record<string, WorkspaceRowDelegate | undefined>)[key];
  if (!delegate) throw new Error(`Unknown Prisma model: ${model}`);
  const row = await asSystem(
    [model],
    'scope parent: which workspace a queued job\'s parent row is in (workspaceId only)',
    async () => await delegate.findUnique({ where: { [idField]: id }, select: { workspaceId: true } }),
  );
  return row?.workspaceId ?? null;
}

/**
 * The organization `workspaceId` belongs to, or null when there is no such workspace. Read as system, like the
 * question above: it is asked to check that org-wide work is queued from a workspace of that org. Only the
 * workspace's orgId is read.
 */
export async function findOrgOfWorkspace(workspaceId: string): Promise<string | null> {
  const row = await asSystem(
    ['Workspace'],
    'scope parent: which org the workspace queuing org-wide work is in (orgId only)',
    async () => await db.workspace.findUnique({ where: { id: workspaceId }, select: { orgId: true } }),
  );
  return row?.orgId ?? null;
}
