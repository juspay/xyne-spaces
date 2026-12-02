import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Ticket id migration (/admin/migrate-tickets-xyneid). TICKET-MIGRATION admins. ──

/**
 * `{ projectCodeMapping: { [projectName]: code }, dryRun?, limitPerProject? }`: the controller
 * checks `projectCodeMapping` itself (400 `{ success: false, error }`), so the fields are open here.
 */
const migrationBody = z.object({
  projectCodeMapping: z.unknown().optional(),
  dryRun: z.unknown().optional(),
  limitPerProject: z.unknown().optional(),
});

const migrationResponse = z.object({
  success: z.literal(true),
  data: z.object({
    jobId: z.string(),
    durationMs: z.number(),
    /** As sent (default false); the preview always answers true. */
    dryRun: z.unknown(),
    totalProjectsMigrated: z.number(),
    totalTicketsMigrated: z.number(),
    vespaJobsQueued: z.number(),
    details: z.array(
      z.object({
        projectName: z.string(),
        projectCode: z.string(),
        projectId: z.string(),
        ticketsCount: z.number(),
        firstNewId: z.string(),
        lastNewId: z.string(),
      }),
    ),
    warnings: z.array(z.string()).optional(),
  }),
});

/** `/admin/migrate-tickets-xyneid`: legacy XYNE-{n} ticket ids to project-scoped {CODE}-{n}. Key order is the mount order. */
export const migrateTicketsXyneid = route('/migrate-tickets-xyneid', {
  migrate: {
    method: 'POST',
    path: '',
    body: migrationBody,
    response: migrationResponse,
  },
  /** The same run as a dry run (no changes). */
  preview: {
    method: 'POST',
    path: '/preview',
    body: migrationBody,
    response: migrationResponse,
  },
});
