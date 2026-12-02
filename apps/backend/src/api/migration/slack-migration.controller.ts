import { api } from '@xyne/shared';
import { ContractError, controller, type AccessCheck } from '@/framework/api';
import { slackMigrationService as service } from '@/migration/self-serve';
import { HttpError, type Actor } from '@/migration/self-serve/service';
import type { QueueName } from '@/migration/self-serve/types';
import type { AuthenticatedUser } from '@/types/express';
import { slackMigrationLimiter } from '@/middleware/rateLimiters';
import { logger } from '@/utils/logger';

/**
 * Self-serve Slack migration routes on the typed framework: listing, deleting and controlling
 * jobs and queues; no req/res, same answers as the Express routes they replace. The routes that
 * collect from Slack or ingest a dump stay on migration/self-serve/routes.ts. Login and workspace
 * scope come from routes.ts; every route has the per-user rate limit the Express router had.
 */

const ok = <T>(data: T) => ({ success: true as const, data });
const fail = (status: number, code: string, message: string) => new ContractError(status, { success: false, error: { code, message } });

function actorOf(user: AuthenticatedUser | undefined): Actor {
  if (!user?.workspaceId) throw fail(401, 'UNAUTHORIZED', 'Authentication required');
  return { userId: user.id, workspaceId: user.workspaceId, name: user.name, email: user.email };
}

/**
 * Runs one service call: the service's HttpError is the route's refusal in the
 * `{ success: false, error: { code, message } }` envelope; anything else is logged and a 500.
 */
async function answer<T>(route: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ContractError) throw error;
    if (error instanceof HttpError) throw fail(error.statusCode, error.code, error.message);
    logger.error('[SlackMigration] unhandled route error', {
      route,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    throw fail(500, 'INTERNAL_ERROR', 'Something went wrong');
  }
}

/** Workspace or org admins and owners, else TICKET-MIGRATION admins (they manage Slack migrations too). */
const migrationAdmin: AccessCheck<void> = async ({ user }) => {
  if (!user) throw fail(401, 'UNAUTHORIZED', 'Authentication required');
  const role = user.role as string | undefined;
  const orgRole = user.orgRole as string | undefined;
  if (role === 'ADMIN' || role === 'OWNER' || orgRole === 'OWNER' || orgRole === 'ADMIN') return;
  const allowed = await service.hasMigrationAdminResource(user.id).catch(() => false);
  if (!allowed) throw fail(403, 'FORBIDDEN', 'Admin access required');
};
/** The per-user throttle the Express router applied to every route. */
const limited = { rateLimit: slackMigrationLimiter };
const adminOnly = { ...limited, checks: { slackMigrationAdmin: migrationAdmin } };

// ── Members ─────────────────────────────────────────────────────────────────

export const myMigrations = controller(api.migration.slackMigration.mine, limited, async ({ user }) =>
  ok(await answer('mine', () => service.getMineList(actorOf(user)))),
);

export const migrationAnnouncement = controller(api.migration.slackMigration.announcement, limited, async ({ user }) =>
  ok(await answer('announcement', () => service.getAnnouncement(actorOf(user)))),
);

/** The submitter deletes their own job (the service checks ownership). */
export const deleteMyMigration = controller(api.migration.slackMigration.deleteMine, limited, async ({ params, user }) => {
  await answer('deleteMine', () => service.remove(params.id, actorOf(user), true));
  return ok({ deleted: true as const });
});

// ── Admins: every migration of the workspace ───────────────────────────────

export const listMigrationJobs = controller(api.migration.slackMigration.jobs, adminOnly, async ({ user }) =>
  ok(await answer('jobs', () => service.listForAdmin(actorOf(user)))),
);

export const exportMigrationJobs = controller(api.migration.slackMigration.exportJobs, adminOnly, async ({ user }) =>
  ok(await answer('exportJobs', () => service.listForAdmin(actorOf(user), 1000))),
);

// ── Ingestion status and stop (the service checks SLACK-MIGRATION-INGEST) ───

export const ingestionStatus = controller(api.migration.slackMigration.ingestion, limited, async ({ user }) =>
  ok(await answer('ingestion', () => service.ingestionStatus(actorOf(user).userId))),
);

export const stopIngestion = controller(api.migration.slackMigration.stopIngestion, limited, async ({ user }) =>
  ok(await answer('stopIngestion', () => service.stopIngestion(actorOf(user)))),
);

// ── Admins: one job ────────────────────────────────────────────────────────

export const stopMigrationJob = controller(api.migration.slackMigration.stop, adminOnly, async ({ params, user }) =>
  ok(await answer('stop', () => service.stop(params.id, actorOf(user)))),
);

export const prioritizeMigrationJob = controller(api.migration.slackMigration.prioritize, adminOnly, async ({ params, user }) =>
  ok(await answer('prioritize', () => service.prioritize(params.id, actorOf(user)))),
);

export const deleteMigrationJob = controller(api.migration.slackMigration.deleteJob, adminOnly, async ({ params, user }) => {
  await answer('deleteJob', () => service.remove(params.id, actorOf(user)));
  return ok({ deleted: true as const });
});

export const pauseMigrationQueue = controller(api.migration.slackMigration.pauseQueue, adminOnly, async ({ params, user }) => {
  await answer('pauseQueue', () => service.pauseQueue(actorOf(user), params.queue as QueueName));
  return ok({ paused: params.queue });
});

export const resumeMigrationQueue = controller(api.migration.slackMigration.resumeQueue, adminOnly, async ({ params, user }) => {
  await answer('resumeQueue', () => service.resumeQueue(actorOf(user), params.queue as QueueName));
  return ok({ resumed: params.queue });
});
