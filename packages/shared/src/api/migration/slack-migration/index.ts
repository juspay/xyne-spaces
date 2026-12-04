import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Self-serve Slack migration (/migration/slack-migration/...). Dashboard login. ──
// Members submit, see, resume and delete their own migrations; admins (workspace or org admins,
// or TICKET-MIGRATION admins) see and control every migration of the workspace. Answers are
// `{ success: true, data }` with the service's own records; refusals are
// `{ success: false, error: { code, message } }`. Requests are rate-limited per user. Bodies are
// read and checked by the service. A DM submission carries the member's own Slack token: the
// backend reads their DMs with it, so collected messages are plain until stored encrypted.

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
  /** The member's own Slack user token (`token`): collects their DMs (202, queued). */
  dm: { method: 'POST', path: '/dm', body: z.object({ token: z.unknown().optional() }), response: serviceAnswer },
  /** A Slack channel into a channel here, from `startDate` (202, queued). */
  channel: {
    method: 'POST',
    path: '/channel',
    body: z.object({
      slackChannelId: z.unknown().optional(),
      xyneChannelId: z.unknown().optional(),
      startDate: z.unknown().optional(),
      announceInSlack: z.unknown().optional(),
    }),
    response: serviceAnswer,
  },
  mine: { method: 'GET', path: '/mine', response: serviceAnswer },
  /** The workspace's announcement banner text. */
  announcement: { method: 'GET', path: '/announcement', response: ok(z.object({ text: z.string() })) },
  /** The submitter deletes their own job. */
  /** The submitter resumes their own stopped or failed job. */
  resumeMine: { method: 'POST', path: '/mine/:id/resume', params: jobId, response: serviceAnswer },
  deleteMine: { method: 'DELETE', path: '/mine/:id', params: jobId, response: ok(z.object({ deleted: z.literal(true) })) },

  // ── Admins: every migration of the workspace ──
  jobs: { method: 'GET', path: '/migration-jobs', response: serviceAnswer },
  /** Up to 1000 jobs, for export. */
  exportJobs: { method: 'GET', path: '/migration-jobs/export', response: serviceAnswer },

  // ── Ingestion control (the service checks SLACK-MIGRATION-INGEST) ──
  ingestion: { method: 'GET', path: '/ingestion', response: serviceAnswer },
  /** Starts the ingestion worker (`approve` only stages jobs). */
  startIngestion: { method: 'POST', path: '/ingestion/start', response: serviceAnswer },
  stopIngestion: { method: 'POST', path: '/ingestion/stop', response: serviceAnswer },

  // ── Admins: act on one job ──
  /** Moves a job awaiting approval into ingestion. */
  approve: adminJobAction('approve'),
  /** Collects the messages sent since the last collection (while awaiting approval). */
  refresh: adminJobAction('refresh'),
  resume: adminJobAction('resume'),
  /** Resets a finished job to await approval, so Approve ingests its stored dump again. */
  reingest: adminJobAction('reingest'),
  stop: adminJobAction('stop'),
  /** Moves a queued job to the front of its queue. */
  prioritize: adminJobAction('prioritize'),
  deleteJob: { method: 'DELETE', path: '/migration-jobs/:id', params: jobId, response: ok(z.object({ deleted: z.literal(true) })) },
  pauseQueue: { method: 'POST', path: '/queues/:queue/pause', params: queue, response: ok(z.object({ paused: z.string() })) },
  resumeQueue: { method: 'POST', path: '/queues/:queue/resume', params: queue, response: ok(z.object({ resumed: z.string() })) },
});
