// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
export {};
// import type { NextFunction, Request, Response } from 'express';
// import { logger } from '@/utils/logger';
// import { Actor, HttpError, SlackMigrationService } from './service';
// import { QueueName } from './types';
//
// /**
//  * Request handlers for the self-serve Slack migration dashboard API.
//  *
//  * Not mounted on any HTTP route. They used to serve /api/migration/slack-migration/* and
//  * /migrate/api/migration/slack-migration/* (behind authMiddleware.authenticate,
//  * inWorkspaceRoute and the per-user slackMigrationLimiter); kept so they can be
//  * re-exposed as typed routes. Admin-only handlers must sit behind `requireAdmin`.
//  * Each handler throws HttpError on failure; `handleError` maps that to the
//  * `{ success: false, error: { code, message } }` envelope the dashboard expected.
//  */
//
// const ok = (data: unknown) => ({ success: true, data });
// const fail = (code: string, message: string) => ({ success: false, error: { code, message } });
//
// interface AuthedUser { id: string; workspaceId: string; name?: string; email?: string; role?: string; orgRole?: string; }
//
// export const actorOf = (req: Request): Actor => {
//   const u = (req as Request & { user?: AuthedUser }).user;
//   if (!u) throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required');
//   return { userId: u.id, workspaceId: u.workspaceId, name: u.name, email: u.email };
// };
//
// export type SlackMigrationHandler = (req: Request, res: Response) => Promise<void>;
//
// export interface SlackMigrationController {
//   /** Middleware: workspace ADMIN/OWNER, org ADMIN/OWNER, or a TICKET-MIGRATION resource admin. */
//   requireAdmin: (req: Request, res: Response, next: NextFunction) => void;
//   /** Error mapper producing the scoped `{ success: false, error }` envelope. */
//   handleError: (err: unknown, req: Request, res: Response, next: NextFunction) => Response;
//
//   // ── Member ──
//   /** was POST /dm */
//   submitDm: SlackMigrationHandler;
//   /** was POST /channel */
//   submitChannel: SlackMigrationHandler;
//   /** was GET /mine */
//   getMine: SlackMigrationHandler;
//   /** was GET /announcement — dashboard announcement banner (per-workspace Superposition text); any member. */
//   getAnnouncement: SlackMigrationHandler;
//   /** was POST /mine/:id/resume — owner self-service (service asserts ownership). */
//   resumeMine: SlackMigrationHandler;
//   /** was DELETE /mine/:id — owner self-service (service asserts ownership). */
//   removeMine: SlackMigrationHandler;
//
//   // ── Ingestion control (gated by SLACK-MIGRATION-INGEST inside the service, not requireAdmin) ──
//   /** was GET /ingestion */
//   getIngestionStatus: SlackMigrationHandler;
//   /** was POST /ingestion/start */
//   startIngestion: SlackMigrationHandler;
//   /** was POST /ingestion/stop */
//   stopIngestion: SlackMigrationHandler;
//
//   // ── Jobs (admin-gated: requireAdmin) ──
//   /** was GET /migration-jobs */
//   listJobs: SlackMigrationHandler;
//   /** was GET /migration-jobs/export */
//   exportJobs: SlackMigrationHandler;
//   /** was POST /migration-jobs/:id/approve */
//   approveJob: SlackMigrationHandler;
//   /** was POST /migration-jobs/:id/refresh */
//   refreshJob: SlackMigrationHandler;
//   /** was POST /migration-jobs/:id/stop */
//   stopJob: SlackMigrationHandler;
//   /** was POST /migration-jobs/:id/resume */
//   resumeJob: SlackMigrationHandler;
//   /** was POST /migration-jobs/:id/reingest — reset a wiped/finished channel to AWAITING_APPROVAL (re-ingest from the GCS dump). */
//   reingestJob: SlackMigrationHandler;
//   /** was POST /migration-jobs/:id/prioritize — jump a queued job to the front of its queue. */
//   prioritizeJob: SlackMigrationHandler;
//   /** was DELETE /migration-jobs/:id */
//   removeJob: SlackMigrationHandler;
//   /** was POST /queues/:queue/pause */
//   pauseQueue: SlackMigrationHandler;
//   /** was POST /queues/:queue/resume */
//   resumeQueue: SlackMigrationHandler;
// }
//
// export function buildSlackMigrationController(service: SlackMigrationService): SlackMigrationController {
//   return {
//     requireAdmin: (req, _res, next) => {
//       const u = (req as Request & { user?: AuthedUser }).user;
//       if (!u) return next(new HttpError(401, 'UNAUTHORIZED', 'Authentication required'));
//       if (u.role === 'ADMIN' || u.role === 'OWNER' || u.orgRole === 'OWNER' || u.orgRole === 'ADMIN') return next();
//       // Fall back to the TICKET-MIGRATION resource — its admins manage Slack migrations too.
//       service.hasMigrationAdminResource(u.id)
//         .then((isAdmin) => (isAdmin ? next() : next(new HttpError(403, 'FORBIDDEN', 'Admin access required'))))
//         .catch(() => next(new HttpError(403, 'FORBIDDEN', 'Admin access required')));
//     },
//
//     handleError: (err, req, res, _next) => {
//       if (err instanceof HttpError) return res.status(err.statusCode).json(fail(err.code, err.message));
//       // Log the real cause of an otherwise-opaque 500 so it isn't swallowed by the generic envelope.
//       logger.error('[SlackMigration] unhandled route error', {
//         method: req.method, path: req.path,
//         error: err instanceof Error ? err.message : String(err),
//         stack: err instanceof Error ? err.stack : undefined,
//       });
//       return res.status(500).json(fail('INTERNAL_ERROR', 'Something went wrong'));
//     },
//
//     submitDm: async (req, res) => {
//       res.status(202).json(ok(await service.submitDm(actorOf(req), req.body?.token)));
//     },
//     submitChannel: async (req, res) => {
//       res.status(202).json(ok(await service.submitChannel(actorOf(req), {
//         slackChannelId: req.body?.slackChannelId,
//         xyneChannelId: req.body?.xyneChannelId,
//         startDate: req.body?.startDate,
//         announceInSlack: !!req.body?.announceInSlack,
//       })));
//     },
//     getMine: async (req, res) => { res.json(ok(await service.getMineList(actorOf(req)))); },
//     getAnnouncement: async (req, res) => { res.json(ok(await service.getAnnouncement(actorOf(req)))); },
//     resumeMine: async (req, res) => { res.json(ok(await service.resume(req.params.id, actorOf(req), true))); },
//     removeMine: async (req, res) => { await service.remove(req.params.id, actorOf(req), true); res.json(ok({ deleted: true })); },
//
//     getIngestionStatus: async (req, res) => { res.json(ok(await service.ingestionStatus(actorOf(req).userId))); },
//     startIngestion: async (req, res) => { res.json(ok(await service.startIngestion(actorOf(req)))); },
//     stopIngestion: async (req, res) => { res.json(ok(await service.stopIngestion(actorOf(req)))); },
//
//     listJobs: async (req, res) => { res.json(ok(await service.listForAdmin(actorOf(req)))); },
//     exportJobs: async (req, res) => { res.json(ok(await service.listForAdmin(actorOf(req), 1000))); },
//     approveJob: async (req, res) => { res.json(ok(await service.approve(req.params.id, actorOf(req)))); },
//     refreshJob: async (req, res) => { res.json(ok(await service.refresh(req.params.id, actorOf(req)))); },
//     stopJob: async (req, res) => { res.json(ok(await service.stop(req.params.id, actorOf(req)))); },
//     resumeJob: async (req, res) => { res.json(ok(await service.resume(req.params.id, actorOf(req)))); },
//     reingestJob: async (req, res) => { res.json(ok(await service.reingest(req.params.id, actorOf(req)))); },
//     prioritizeJob: async (req, res) => { res.json(ok(await service.prioritize(req.params.id, actorOf(req)))); },
//     removeJob: async (req, res) => { await service.remove(req.params.id, actorOf(req)); res.json(ok({ deleted: true })); },
//     pauseQueue: async (req, res) => {
//       await service.pauseQueue(actorOf(req), req.params.queue as QueueName); res.json(ok({ paused: req.params.queue }));
//     },
//     resumeQueue: async (req, res) => {
//       await service.resumeQueue(actorOf(req), req.params.queue as QueueName); res.json(ok({ resumed: req.params.queue }));
//     },
//   };
// }
