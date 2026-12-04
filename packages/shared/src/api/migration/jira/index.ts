import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── Jira migration (/migration/jira/...). TICKET-MIGRATION admins. ──
// Previews and runs imports from a Jira project, moves or purges what an import created, and
// reports on imports. Every answer is `{ success: true, data }`; previews, run results and job
// records are the migration services' own objects, passed through whole. Bodies are read and
// checked by the handlers. The backend reads Jira with the server's Jira credentials: issue text
// and people are plain here, and are encrypted at rest when an import writes them.

const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });
const serviceAnswer = ok(serviceObject);
const jobAction = (action: string) => ({ method: 'POST', path: `/${action}/:jobId`, params: jobIdParams, response: ok(serviceObject.nullable()) }) as const;

/** A started import job: its id and project key, and the board and targets as the body gave them. */
const startedJob = z.object({
  jobId: z.string(),
  jiraProjectKey: z.string(),
  jiraBoardId: z.unknown(),
  jiraBoardName: z.unknown(),
  targetProjectId: z.unknown(),
  targetBoardId: z.unknown(),
  targetChannelId: z.unknown(),
});

/** `/migration/jira`. Key order is the mount order. */
export const jira = route('/jira', {
  /** What an import of a Jira project (or some of its issues) would bring in, page by page. */
  preview: { method: 'POST', path: '/preview', body: openBody, response: serviceAnswer },
  /** The Jira people an import would meet, matched to users where possible, page by page. */
  resolveUsers: { method: 'POST', path: '/resolve-users', body: openBody, response: serviceAnswer },
  /** Starts an import; it runs in the background (`status`, `pause`, `resume`, `stop`). */
  execute: { method: 'POST', path: '/execute', body: openBody, response: ok(z.object({ jobId: z.string() })) },
  /** Starts several imports, run one after another in the background. */
  bulkExecute: { method: 'POST', path: '/bulk-execute', body: openBody, response: ok(z.object({ jobs: z.array(startedJob) })) },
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
