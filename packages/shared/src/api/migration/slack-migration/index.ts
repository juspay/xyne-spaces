import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Self-serve Slack migration (/migration/slack-migration/...). Dashboard login. ──
// Members see and delete their own migrations; admins (workspace or org admins, or
// TICKET-MIGRATION admins) see and control every migration of the workspace. The routes that
// submit, collect from Slack or ingest stay on the Express router (migration/self-serve). Answers are
// `{ success: true, data }` with the service's own records; refusals are
// `{ success: false, error: { code, message } }`. Requests are rate-limited per user.

/** The service's answer: a job view, a list of them, ingestion state or similar. */
const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });
const serviceAnswer = ok(z.unknown());
const jobId = z.object({ id: z.string().min(1) });
const queue = z.object({ queue: z.string().min(1) });

const adminJobAction = (action: string) =>
  ({ method: 'POST', path: `/migration-jobs/:id/${action}`, params: jobId, response: serviceAnswer }) as const;

/** `/migration/slack-migration`. Key order is the mount order. */
export const slackMigration = route('/slack-migration', {
  // ── Members ──
  mine: { method: 'GET', path: '/mine', response: serviceAnswer },
  /** The workspace's announcement banner text. */
  announcement: { method: 'GET', path: '/announcement', response: ok(z.object({ text: z.string() })) },
  /** The submitter deletes their own job. */
  deleteMine: { method: 'DELETE', path: '/mine/:id', params: jobId, response: ok(z.object({ deleted: z.literal(true) })) },

  // ── Admins: every migration of the workspace ──
  jobs: { method: 'GET', path: '/migration-jobs', response: serviceAnswer },
  /** Up to 1000 jobs, for export. */
  exportJobs: { method: 'GET', path: '/migration-jobs/export', response: serviceAnswer },

  // ── Ingestion control (the service checks SLACK-MIGRATION-INGEST) ──
  ingestion: { method: 'GET', path: '/ingestion', response: serviceAnswer },
  stopIngestion: { method: 'POST', path: '/ingestion/stop', response: serviceAnswer },

  // ── Admins: act on one job ──
  stop: adminJobAction('stop'),
  /** Moves a queued job to the front of its queue. */
  prioritize: adminJobAction('prioritize'),
  deleteJob: { method: 'DELETE', path: '/migration-jobs/:id', params: jobId, response: ok(z.object({ deleted: z.literal(true) })) },
  pauseQueue: { method: 'POST', path: '/queues/:queue/pause', params: queue, response: ok(z.object({ paused: z.string() })) },
  resumeQueue: { method: 'POST', path: '/queues/:queue/resume', params: queue, response: ok(z.object({ resumed: z.string() })) },
});
