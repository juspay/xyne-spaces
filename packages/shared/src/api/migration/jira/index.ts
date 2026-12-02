import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── Jira migration (/migration/jira/...). TICKET-MIGRATION admins. ──
// Moves or purges what a Jira import created, and reports on imports. Every answer is
// `{ success: true, data }`; run results and job records are the migration services' own
// objects, passed through whole. Bodies are read and checked by the handlers. Preview,
// resolve-users, execute and bulk-execute stay on the Express router (migration/jira): they fetch
// issues and comments from Jira.

const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });
const serviceAnswer = ok(serviceObject);
const jobAction = (action: string) => ({ method: 'POST', path: `/${action}/:jobId`, params: jobIdParams, response: ok(serviceObject.nullable()) }) as const;

/** `/migration/jira`. Key order is the mount order. */
export const jira = route('/jira', {
  /** The boards of a Jira project (`projectKey`). */
  boards: {
    method: 'GET',
    path: '/boards',
    query: z.object({ projectKey: z.string().optional() }),
    response: ok(z.array(z.object({ id: z.number(), name: z.string(), type: z.string().nullable() }))),
  },
  /** Moves a channel (and its imported tickets) to another project. */
  moveChannelProject: { method: 'POST', path: '/move-channel-project', body: openBody, response: serviceAnswer },
  /** Moves an imported Jira project's tickets to another board. */
  moveJiraProjectBoard: { method: 'POST', path: '/move-jira-project-board', body: openBody, response: serviceAnswer },
  /** Moves an imported Jira project's tickets to another channel. */
  moveJiraProjectChannel: { method: 'POST', path: '/move-jira-project-channel', body: openBody, response: serviceAnswer },
  /** Removes what an import created (a dry run only counts). */
  purgeProjectMigration: { method: 'POST', path: '/purge-project-migration', body: openBody, response: serviceAnswer },
  /** Deletes the stage timers an import created. */
  deleteMigratedStageEta: {
    method: 'POST',
    path: '/delete-migrated-stage-eta',
    body: openBody,
    response: z.union([
      z.object({
        success: z.literal(true),
        dryRun: z.literal(true),
        jiraMigratedTickets: z.number(),
        stageEtaEntriesToDelete: z.number(),
        message: z.string(),
      }),
      z.object({ success: z.literal(true), dryRun: z.literal(false), jiraMigratedTickets: z.number(), stageEtaEntriesDeleted: z.number() }),
    ]),
  },
  /** Looks a Jira account id up in the configured user-map CSV. */
  userMapLookup: {
    method: 'POST',
    path: '/user-map/lookup',
    body: openBody,
    response: ok(
      z.object({ location: z.string().nullable(), rows: z.number(), accountId: z.string(), key: z.string(), mappedEmail: z.string().nullable() }),
    ),
  },
  status: { method: 'GET', path: '/status/:jobId', params: jobIdParams, response: serviceAnswer },
  pause: jobAction('pause'),
  resume: jobAction('resume'),
  stop: jobAction('stop'),
  /** Past imports (their external sources). */
  history: { method: 'GET', path: '/history', response: ok(z.array(serviceObject)) },
});
