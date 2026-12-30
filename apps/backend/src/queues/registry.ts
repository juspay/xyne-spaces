/**
 * Every Bull queue the backend creates, in one table, with how its jobs are scoped: every job
 * belongs to one DB row (its parent), read from the job's data by `parentOf`. The job is queued
 * with a scope token for that row, from the row's workspace.
 *
 * A queue missing here can't be queued on. The table is one constant in this file, so a lookup
 * never depends on which modules have been loaded.
 */
import { config } from '@/config/env';
import { parseParent, type Parent, type ParentKind } from '@/services/scopeParent';

/**
 * A job's parent. `gone`: the job is for a row being deleted (a search index delete), so its row may be missing: its
 * token is signed for the workspace the job is queued from, never one its data names, and only a row that still
 * exists in another workspace is refused.
 */
export type JobParent = Parent & { gone?: true };

export type QueueDef<D = any> = { name: string; token: 'perParent'; parentOf: (data: D) => JobParent };

export function defineTokenQueue<D>(name: string, parentOf: (data: D) => JobParent): QueueDef<D> {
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

/** The row a tag generation job's record is, by its source type; the source id is the row's id. */
const TAGGED_ROWS: Readonly<Record<string, ParentKind>> = { 'desk-email': 'email', 'desk-ticket': 'ticket' };

/**
 * The row each search schema's document is built from, by its docId (fetchDataBySchema). A memory document is built
 * from no row: a job for one is refused.
 */
const SEARCH_DOC_ROWS: Readonly<Record<string, ParentKind>> = {
  ticket: 'ticket',
  chat_message: 'message',
  chat_attachment: 'attachment',
  chat_container: 'channel',
  project: 'project',
  user: 'user',
  mail: 'email',
  app: 'app',
  call: 'callRow',
};

/** The same for the file schema, by its sub-app. A collection file's document is keyed by its file id. */
const SEARCH_FILE_ROWS: Readonly<Record<string, ParentKind>> = {
  CANVAS: 'canvas',
  TRANSCRIPT: 'callRow',
  RCA: 'rca',
  COLLECTIONS: 'collectionFile',
  CHAT_ATTACHMENT: 'attachment',
  TICKET_ATTACHMENT: 'attachment',
};

/** A search indexing job's parent: the row its document is built from; for a delete, that row as it was. */
function searchDocParent(queue: string, data: JobData): JobParent {
  const schema = data.schema;
  const kind = schema === 'file' ? SEARCH_FILE_ROWS[String(data.app)] : SEARCH_DOC_ROWS[String(schema)];
  if (!kind) throw new Error(`A job on ${queue} for ${String(schema)}${schema === 'file' ? `/${String(data.app)}` : ''} has no row to name`);
  const id = idIn(queue, data, 'docId');
  return data.jobType === 'delete' ? { kind, id, gone: true } : { kind, id };
}

/** The Vespa indexing queues, as configured. */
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
  // The tagged record, by its source type.
  defineTokenQueue<JobData>('tag-generation', (data) => {
    const kind = TAGGED_ROWS[String(data.sourceType)];
    if (!kind) throw new Error(`A job on tag-generation for source type ${String(data.sourceType)} has no row to name`);
    return { kind, id: idIn('tag-generation', data, 'sourceId') };
  }),
  // Mailbox refetch and cursor catch-up name the mailbox; a social refetch names the desk.
  defineTokenQueue<JobData>('email-fetch', (data) =>
    typeof data.sourceId === 'string'
      ? { kind: 'source', id: idIn('email-fetch', data, 'sourceId') }
      : { kind: 'channel', id: idIn('email-fetch', data, 'channelId') },
  ),
  byField('gmail-poll-mailbox', 'source', 'sourceId'),
  byField('google-calendar-sync', 'source', 'sourceId'),
  byField('microsoft-calendar-sync', 'source', 'sourceId'),
  byField('slack-migration-nightly', 'channel', 'xyneChannelId'),

  // Workflows and automations.
  byField('workflows-execution', 'workflowRun', 'executionId'),
  byField('conversational-flow-execution', 'workflowRun', 'executionId'),
  byField('workflows-cron', 'workflow', 'workflowId'),
  byField('automations', 'workflowRun', 'executionId'),
  byField('automations-schedule', 'workflowRun', 'executionId'),
  byField('desk-label-backfill', 'workflow', 'workflowId'),

  // Files.
  // Renditions: the attachment whose file they are made from.
  byField('heic-renditions', 'attachment', 'attachmentId'),
  byField('video-renditions', 'attachment', 'attachmentId'),
  byField('drive-import', 'collection', 'collectionId'),

  // A decided email, else the record the comparison was queued under (`parent`, kind:id).
  defineTokenQueue<JobData>('decision-evaluation', (data) => {
    const emailId = (data.input as JobData | undefined)?.emailId;
    if (typeof emailId === 'string' && emailId) return { kind: 'email', id: emailId };
    const parent = typeof data.parent === 'string' ? parseParent(data.parent) : null;
    if (!parent) throw new Error('A job on decision-evaluation needs input.emailId or parent in its data to name its parent');
    return parent;
  }),
  // Search indexing: the row the document is built from.
  ...vespaQueueNames().map((name) => defineTokenQueue<JobData>(name, (data) => searchDocParent(name, data))),
];

export const QUEUES: readonly QueueDef[] = PER_PARENT;

/**
 * Queues whose jobs each run across every workspace, so none can carry a scope token for one record: adds to them are
 * dropped and their processors are not started (queues/jobScopeHooks.ts) until each is reshaped per record.
 */
export const DISABLED_QUEUES: ReadonlySet<string> = new Set([
  'assignment-drain-sweep',
  'call-push-dlq',
  'desk-report-cleanup',
  'desk-report-generation',
  'eta-deadline-check',
  'facebook-catch-up',
  'gmail-poll',
  'gmail-watch-renewal',
  'instagram-token-refresh',
  'meet-transcript',
  'notification-dlq',
  'on-call-rotation',
  'personalization-sync',
  'recap-cleanup',
  'recording-cleanup',
  'stage-eta-deadline-check',
  'warm-user-registry',
  'watch-renewal',
]);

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
