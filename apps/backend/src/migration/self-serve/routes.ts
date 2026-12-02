import { NextFunction, Request, Response, Router } from 'express';
import { logger } from '@/utils/logger';
import { slackMigrationLimiter } from '@/middleware/rateLimiters';
import { Actor, HttpError, SlackMigrationService } from './service';

const ok = (data: unknown) => ({ success: true, data });
const fail = (code: string, message: string) => ({ success: false, error: { code, message } });

interface AuthedUser { id: string; workspaceId: string; name?: string; email?: string; role?: string; orgRole?: string; }

const actorOf = (req: Request): Actor => {
  const u = (req as Request & { user?: AuthedUser }).user;
  if (!u) throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required');
  return { userId: u.id, workspaceId: u.workspaceId, name: u.name, email: u.email };
};

const requireAdmin = (service: SlackMigrationService) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    const u = (req as Request & { user?: AuthedUser }).user;
    if (!u) return next(new HttpError(401, 'UNAUTHORIZED', 'Authentication required'));
    if (u.role === 'ADMIN' || u.role === 'OWNER' || u.orgRole === 'OWNER' || u.orgRole === 'ADMIN') return next();
    // Fall back to the TICKET-MIGRATION resource — its admins manage Slack migrations too.
    service.hasMigrationAdminResource(u.id)
      .then((ok) => (ok ? next() : next(new HttpError(403, 'FORBIDDEN', 'Admin access required'))))
      .catch(() => next(new HttpError(403, 'FORBIDDEN', 'Admin access required')));
  };

const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => { fn(req, res).catch(next); };

/**
 * The self-serve Slack migration routes still on Express: the ones that collect from Slack or
 * ingest a collected dump (the backend holds that content as plain text, so they stay here as
 * they were). Every other self-serve route is typed (api/migration/slack-migration.controller.ts).
 */
export function buildRouter(service: SlackMigrationService): Router {
  const router = Router();
  const admin = requireAdmin(service);
  router.use(slackMigrationLimiter); // per-user throttle — this feature runs on one pod


  // ── Member ────────────────────────────────────────────────────────────────
  router.post('/dm', wrap(async (req, res) => {
    res.status(202).json(ok(await service.submitDm(actorOf(req), req.body?.token)));
  }));
  router.post('/channel', wrap(async (req, res) => {
    res.status(202).json(ok(await service.submitChannel(actorOf(req), {
      slackChannelId: req.body?.slackChannelId,
      xyneChannelId: req.body?.xyneChannelId,
      startDate: req.body?.startDate,
      announceInSlack: !!req.body?.announceInSlack,
    })));
  }));
  // Owner self-service: the submitter can resume their OWN job (service asserts ownership) — no admin needed.
  router.post('/mine/:id/resume', wrap(async (req, res) => { res.json(ok(await service.resume(req.params.id, actorOf(req), true))); }));

  // ── Ingestion control — gated by SLACK-MIGRATION-INGEST, not the admin role.
  //    `approve` only stages jobs; this starts the worker.
  router.post('/ingestion/start', wrap(async (req, res) => {
    res.json(ok(await service.startIngestion(actorOf(req))));
  }));

  // ── Jobs (admin-gated) ─────────────────────────────────────────────────────
  router.post('/migration-jobs/:id/approve', admin, wrap(async (req, res) => { res.json(ok(await service.approve(req.params.id, actorOf(req)))); }));
  router.post('/migration-jobs/:id/refresh', admin, wrap(async (req, res) => { res.json(ok(await service.refresh(req.params.id, actorOf(req)))); }));
  router.post('/migration-jobs/:id/resume', admin, wrap(async (req, res) => { res.json(ok(await service.resume(req.params.id, actorOf(req)))); }));
  // Recover a wiped/finished channel: reset it to AWAITING_APPROVAL so Approve re-ingests from the existing GCS dump (no re-collect).
  router.post('/migration-jobs/:id/reingest', admin, wrap(async (req, res) => { res.json(ok(await service.reingest(req.params.id, actorOf(req)))); }));

  // Scoped error handler → consistent envelope
  router.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.statusCode).json(fail(err.code, err.message));
    // Log the real cause of an otherwise-opaque 500 so it isn't swallowed by the generic envelope.
    logger.error('[SlackMigration] unhandled route error', {
      method: req.method, path: req.path,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    return res.status(500).json(fail('INTERNAL_ERROR', 'Something went wrong'));
  });

  return router;
}
