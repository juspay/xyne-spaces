/**
 * Every Bull queue the backend creates, in one table, with how its jobs are scoped:
 *
 * - `perParent`: every job belongs to one DB row (its parent), read from the job's data by
 *   `parentOf`. The job is queued with a scope token for that row, from the row's workspace.
 * - `none`: the queue's jobs carry no token and can't make internal service calls. Each names why
 *   (TokenlessReason). A sweep that has per-row work to do queues it on a `perParent` queue, from
 *   each row's workspace, and does none of it itself.
 *
 * A queue missing here can't be queued on. The table is one constant in this file, so a lookup
 * never depends on which modules have been loaded.
 */
import { config } from '@/config/env';
import type { Parent, ParentKind } from '@/services/scopeParent';

/** Why a queue's jobs carry no scope token. */
export type TokenlessReason =
  /**
   * A repeatable system job over every workspace (or rows across workspaces). It reads plain
   * columns, touches Redis, or queues per-row jobs from each row's workspace; it belongs to no row.
   */
  | 'cross-workspace-sweep'
  /** A timer that polls an outside system for every connected account, in no one workspace. */
  | 'external-poll'
  /** Copies of failed jobs, kept for inspection. Nothing processes them. */
  | 'dead-letter'
  /** A queue that is no longer used: opened only to delete what is left of it in Redis. */
  | 'retired';

export type QueueDef<D = any> =
  | { name: string; token: 'perParent'; parentOf: (data: D) => Parent }
  | { name: string; token: 'none'; reason: TokenlessReason };

export function defineTokenQueue<D>(name: string, parentOf: (data: D) => Parent): QueueDef<D> {
  return { name, token: 'perParent', parentOf };
}

export function defineTokenlessQueue(name: string, reason: TokenlessReason): QueueDef {
  return { name, token: 'none', reason };
}

/** Job data as `parentOf` reads it: the fields named below, whatever else it carries. */
type JobData = Record<string, unknown>;

/** `data[field]`, a non-empty string; throws naming the queue and field otherwise. */
function idIn(queue: string, data: JobData | null | undefined, field: string): string {
  const value = data?.[field];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`A job on ${queue} needs ${field} in its data to name its parent`);
  }
  return value;
}

/** A queue whose jobs all belong to the `kind` row named by `data[field]`. */
function byField(name: string, kind: ParentKind, field: string): QueueDef<JobData> {
  return defineTokenQueue<JobData>(name, (data) => ({ kind, id: idIn(name, data, field) }));
}

/** The Vespa indexing queues, as configured. Their jobs are for the workspace they index in. */
function vespaQueueNames(): string[] {
  const { queueNames, fileQueueName, workerQueueName, backfillQueueNames, backfillFileQueueName } = config.vespa;
  const names = [queueNames, fileQueueName, workerQueueName, backfillQueueNames, backfillFileQueueName]
    .flatMap((list) => (list ?? '').split(','))
    .map((name) => name.trim())
    .filter((name) => name !== '');
  return [...new Set(names)];
}

const TOKENLESS: ReadonlyArray<readonly [string, TokenlessReason]> = [
  // Sweeps run by the API.
  ['assignment-drain-sweep', 'cross-workspace-sweep'],
  ['on-call-rotation', 'cross-workspace-sweep'],
  ['warm-user-registry', 'cross-workspace-sweep'],
  ['watch-renewal', 'cross-workspace-sweep'],
  // Ticks run by the API that queue per-row jobs (on the perParent queues below) and do no work.
  ['personalization-sync', 'cross-workspace-sweep'],
  ['gmail-poll', 'external-poll'],
  ['meet-bot', 'external-poll'],
  ['meet-transcript', 'external-poll'],
  // The API adds these repeatables but nothing processes them.
  ['eta-deadline-check', 'cross-workspace-sweep'],
  ['stage-eta-deadline-check', 'cross-workspace-sweep'],
  // Never started.
  ['recording-cleanup', 'cross-workspace-sweep'],
  ['gmail-watch-renewal', 'cross-workspace-sweep'],
  ['recap-cleanup', 'cross-workspace-sweep'],
  ['desk-report-generation', 'cross-workspace-sweep'],
  ['desk-report-cleanup', 'cross-workspace-sweep'],
  ['instagram-token-refresh', 'cross-workspace-sweep'],
  ['facebook-catch-up', 'cross-workspace-sweep'],
  ['notification-dlq', 'dead-letter'],
  ['call-push-dlq', 'dead-letter'],
  ['product-insights-recluster', 'retired'],
];

const PER_PARENT: ReadonlyArray<QueueDef<JobData>> = [
  // Notifications: the recipient.
  byField('notification-queue', 'user', 'userId'),
  byField('call-push-queue', 'user', 'userId'),
  byField('call-timeout-queue', 'call', 'callExternalId'),
  byField('scheduled-call-reminders', 'call', 'callExternalId'),
  byField('bookmark-reminders', 'user', 'userId'),
  byField('proactive-nudge', 'user', 'userId'),
  // One user's personalization signals, queued by the hourly sweep.
  byField('personalization-sync-user', 'user', 'userId'),

  // Calls and recordings. A call is named by its room name (Call.externalId).
  byField('transcript-ready', 'call', 'callId'),
  byField('call-calendar-push', 'call', 'callExternalId'),
  // The Meet bot's and Meet transcripts' per-call jobs, queued by their minute's pass.
  byField('meet-bot-call', 'call', 'callId'),
  byField('meet-transcript-call', 'call', 'callId'),
  byField('recording-stitch', 'recording', 'recordingId'),
  byField('call-transcription', 'email', 'emailId'),

  // Messages and conversations.
  byField('scheduled-messages', 'scheduledMessage', 'messageId'),
  byField('delayed-messages', 'delayedMessage', 'delayedMessageId'),
  byField('message-classification', 'conversation', 'conversationId'),
  byField('radar-execution', 'conversation', 'conversationId'),
  byField('bot-execution', 'conversation', 'conversationId'),
  defineTokenQueue<JobData>('proactive-episode', (data) => {
    const name = 'proactive-episode';
    if (data.type === 'message') return { kind: 'message', id: idIn(name, data, 'messageId') };
    if (data.type === 'deadline') return { kind: 'channel', id: idIn(name, data, 'channelId') };
    return { kind: 'proactivityEpisode', id: idIn(name, data, 'episodeId') };
  }),

  // Desk: tickets, emails, mailboxes.
  byField('email-classification', 'ticket', 'ticketId'),
  byField('auto-draft', 'ticket', 'ticketId'),
  byField('auto-assign-sweep', 'channel', 'channelId'),
  byField('assignment-drain', 'userGroup', 'userGroupId'),
  byField('assignment-reactivation', 'user', 'userId'),
  byField('ticket-reassignment', 'user', 'userId'),
  byField('presence-cleanup', 'user', 'userId'),
  byField('board-config-copy', 'board', 'targetBoardId'),
  defineTokenQueue<JobData>('tag-generation', (data) =>
    data.sourceType === 'desk-email'
      ? { kind: 'email', id: idIn('tag-generation', data, 'sourceId') }
      : { kind: 'workspace', id: idIn('tag-generation', data, 'workspaceId') },
  ),
  // Mailbox refetch and cursor catch-up name the mailbox; a social refetch names the desk.
  defineTokenQueue<JobData>('email-fetch', (data) =>
    typeof data.sourceId === 'string'
      ? { kind: 'source', id: idIn('email-fetch', data, 'sourceId') }
      : { kind: 'channel', id: idIn('email-fetch', data, 'channelId') },
  ),
  byField('gmail-poll-mailbox', 'source', 'sourceId'),
  byField('google-calendar-sync', 'source', 'sourceId'),
  byField('microsoft-calendar-sync', 'source', 'sourceId'),
  byField('watch-renewal-workspace', 'workspace', 'workspaceId'),
  byField('slack-migration-nightly', 'channel', 'xyneChannelId'),

  // Workflows and automations.
  byField('workflows-execution', 'workflowRun', 'executionId'),
  byField('conversational-flow-execution', 'workflowRun', 'executionId'),
  byField('workflows-cron', 'workflow', 'workflowId'),
  byField('automations', 'workflowRun', 'executionId'),
  byField('automations-schedule', 'workflowRun', 'executionId'),
  byField('desk-label-backfill', 'workflow', 'workflowId'),

  // Files.
  byField('heic-renditions', 'workspace', 'workspaceId'),
  byField('video-renditions', 'workspace', 'workspaceId'),
  byField('drive-import', 'collection', 'collectionId'),

  // Org-wide reports (team intelligence): the organization.
  byField('team-intelligence-user-ingestion', 'org', 'orgId'),
  byField('team-intelligence-team-summary', 'org', 'orgId'),
  byField('team-intelligence-org-summary', 'org', 'orgId'),

  // Workspace-scoped work with no finer row.
  byField('decision-evaluation', 'workspace', 'workspaceId'),
  // Search indexing: a job is for the workspace it indexes in (a deleted document has no row left).
  ...vespaQueueNames().map((name) => byField(name, 'workspace', 'workspaceId')),
];

export const QUEUES: readonly QueueDef[] = [
  ...PER_PARENT,
  ...TOKENLESS.map(([name, reason]) => defineTokenlessQueue(name, reason)),
];

const BY_NAME: ReadonlyMap<string, QueueDef> = (() => {
  const byName = new Map<string, QueueDef>();
  for (const def of QUEUES) {
    if (byName.has(def.name)) throw new Error(`Queue ${def.name} is defined twice in the queue registry`);
    byName.set(def.name, def);
  }
  return byName;
})();

export function queueDefOf(name: string): QueueDef | undefined {
  return BY_NAME.get(name);
}
