import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── Jira migration (/migration/jira/...). TICKET-MIGRATION admins. ──
// Previews and runs imports from a Jira project, moves or purges what an import created, and
// reports on imports. Every answer is `{ success: true, data }`; previews, run results and job
// records are the migration services' own objects, passed through whole. Bodies are read and
// checked by the handlers. With the migration gateway on, the backend reads Jira through the
// egress proxy and the encryption service's ingest: it holds people, statuses and other
// metadata, never what a person wrote (descriptions, comments, file names, text fields), which
// it stores as it gets it and answers with as `unreadableString()`.

const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });
const serviceAnswer = ok(serviceObject);

/** A preview: the migration service's object, with the text it carries marked encrypted. */
const previewAnswer = ok(
  z.looseObject({
    customFieldMappings: z.array(z.looseObject({ sampleValues: z.array(unreadableString()) })),
    issueSamples: z.array(z.looseObject({ summary: unreadableString() })),
    filterOptions: z.looseObject({ epics: z.array(z.looseObject({ summary: unreadableString() })) }),
  }),
);

/** A job's progress record: the migration service's object, each issue's summary marked encrypted. */
const jobProgress = z.looseObject({ issueResults: z.array(z.looseObject({ summary: unreadableString() })) });
const statusAnswer = ok(jobProgress);
/** Pause, resume or stop a job: its progress record after the change, or null when there is none. */
const jobAction = (action: string) => ({ method: 'POST', path: `/${action}/:jobId`, params: jobIdParams, response: ok(jobProgress.nullable()) }) as const;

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
  preview: { method: 'POST', path: '/preview', body: openBody, response: previewAnswer },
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
  /** A job's progress; each issue's summary as `tickets.title` stores it. */
  status: { method: 'GET', path: '/status/:jobId', params: jobIdParams, response: statusAnswer },
  pause: jobAction('pause'),
  resume: jobAction('resume'),
  stop: jobAction('stop'),
  /** Past imports (their external sources). */
  history: { method: 'GET', path: '/history', response: ok(z.array(serviceObject)) },
});
