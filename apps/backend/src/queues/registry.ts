/**
 * Every Bull queue the backend creates, in one table, with how its jobs are scoped: every job
 * belongs to one DB row (its parent), read from the job's data by `parentOf`. The job is queued
 * with a scope token for that row, from the row's workspace.
 *
 * A queue missing here can't be queued on. The table is one constant in this file, so a lookup
 * never depends on which modules have been loaded.
 */
import { config } from '@/config/env';
import type { Parent, ParentKind } from '@/services/scopeParent';

export type QueueDef<D = any> = { name: string; token: 'perParent'; parentOf: (data: D) => Parent };

export function defineTokenQueue<D>(name: string, parentOf: (data: D) => Parent): QueueDef<D> {
  return { name, token: 'perParent', parentOf };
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

const PER_PARENT: ReadonlyArray<QueueDef<JobData>> = [
  // Notifications: the recipient.
  byField('notification-queue', 'user', 'userId'),
  byField('call-push-queue', 'user', 'userId'),
  byField('call-timeout-queue', 'call', 'callExternalId'),
  byField('scheduled-call-reminders', 'call', 'callExternalId'),
  byField('bookmark-reminders', 'user', 'userId'),
  byField('proactive-nudge', 'user', 'userId'),
  // One user's personalization signals.
  byField('personalization-sync-user', 'user', 'userId'),

  // Calls and recordings. A call is named by its room name (Call.externalId).
  byField('transcript-ready', 'call', 'callId'),
  byField('call-calendar-push', 'call', 'callExternalId'),
  // The Meet bot's and Meet transcripts' per-call jobs.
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

export const QUEUES: readonly QueueDef[] = PER_PARENT;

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
