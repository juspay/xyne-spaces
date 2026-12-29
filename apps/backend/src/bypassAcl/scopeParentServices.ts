import type { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { asSystem } from './base';

type WorkspaceRowDelegate = {
  findFirst(args: { where: Record<string, string>; select: { workspaceId: true } }): Promise<{ workspaceId: string | null } | null>;
};

/**
 * The workspace the row of `model` whose `idField` is `id` is in, or null when there is no such row. A column shared by
 * several rows (a collection file's versions) names rows of one workspace: the first is read. Read as system: the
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
    async () => await delegate.findFirst({ where: { [idField]: id }, select: { workspaceId: true } }),
  );
  return row?.workspaceId ?? null;
}
