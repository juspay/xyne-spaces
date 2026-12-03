import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Queue management (/queues): stats and clearing of the managed Bull queues. CLEAR-QUEUE admins only. ──

const queueName = z.object({ queueName: z.string() });

/** One repeatable job as Bull lists it (`cron` is null for an `every` job); `next` is an ISO date. */
const repeatableJob = z.object({ name: z.string(), key: z.string(), cron: z.string().nullable(), next: z.string() });

/** `/queues`: the managed queues. Key order is the mount order. */
export const queues = route('/queues', {
  /** One queue's job counts and repeatable jobs; 404 for an unknown queue. */
  stats: {
    method: 'GET',
    path: '/stats/:queueName',
    params: queueName,
    response: z.object({
      success: z.literal(true),
      queue: z.string(),
      counts: z.object({
        waiting: z.number(),
        active: z.number(),
        delayed: z.number(),
        completed: z.number(),
        failed: z.number(),
        total: z.number(),
      }),
      repeatableJobs: z.array(repeatableJob),
    }),
  },
  /** Removes the queue's repeatable jobs and, unless `repeatableOnly`, cleans every job state. */
  clear: {
    method: 'POST',
    path: '/clear/:queueName',
    params: queueName,
    body: z.object({ repeatableOnly: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      queue: z.string(),
      results: z.record(z.string(), z.union([z.number(), z.array(z.string())])),
    }),
  },
  /** Every managed queue's counts; a queue that failed to report carries `{ error }`. */
  allStats: {
    method: 'GET',
    path: '/all-stats',
    response: z.object({
      success: z.literal(true),
      queues: z.record(
        z.string(),
        z.union([
          z.object({
            waiting: z.number(),
            active: z.number(),
            delayed: z.number(),
            repeatableJobsCount: z.number(),
            repeatableJobs: z.array(z.object({ name: z.string(), cron: z.string().nullable(), next: z.string() })),
          }),
          z.object({ error: z.string() }),
        ]),
      ),
    }),
  },
});
