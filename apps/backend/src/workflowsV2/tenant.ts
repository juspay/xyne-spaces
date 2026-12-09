/**
 * The tenant a piece of workflow work belongs to, carried with the work when it leaves the
 * request: a queued pass, a cron repeatable, a claw callback URL.
 *
 * Work comes back with no context of its own. Stamping the workspace and user when it goes out
 * lets the consumer open the same scope again with `runWithContext`, instead of reading the
 * row as system to find out whose it is.
 */
import { getContextOrNull, runWithContext } from '@/database/tenant/context';

export interface WorkflowTenant {
  workspaceId: string;
  userId: string;
}

/** The current context's tenant, or null with no context or under `system` (no single workspace). */
export function currentWorkflowTenant(): WorkflowTenant | null {
  const ctx = getContextOrNull();
  if (!ctx || ctx.actor === 'system') return null;
  return { workspaceId: ctx.workspaceId, userId: ctx.userId };
}

/** The tenant stamped on a job, or null for a job queued before stamping. */
export function stampedTenant(data: { workspaceId?: string; userId?: string }): WorkflowTenant | null {
  return data.workspaceId && data.userId ? { workspaceId: data.workspaceId, userId: data.userId } : null;
}

/**
 * Run `fn` in the tenant's workspace, as its user. Awaited inside the scope: a Prisma query runs
 * when it is awaited, not when it is built.
 */
export function runAsWorkflowTenant<T>(tenant: WorkflowTenant, fn: () => Promise<T>): Promise<T> {
  return runWithContext({ userId: tenant.userId, workspaceId: tenant.workspaceId }, async () => await fn());
}
