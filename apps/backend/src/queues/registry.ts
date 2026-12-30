/**
 * Every Bull queue the backend creates, in one table. A job is queued with a scope token for the
 * workspace it is queued from.
 *
 * A queue missing here can't be queued on. The table is one constant in this file, so a lookup
 * never depends on which modules have been loaded.
 */
import { config } from '@/config/env';

/** The Vespa indexing queues, as configured. */
function vespaQueueNames(): string[] {
  const { queueNames, fileQueueName, workerQueueName, backfillQueueNames, backfillFileQueueName } = config.vespa;
  const names = [queueNames, fileQueueName, workerQueueName, backfillQueueNames, backfillFileQueueName]
    .flatMap((list) => (list ?? '').split(','))
    .map((name) => name.trim())
    .filter((name) => name !== '');
  return [...new Set(names)];
}

export const QUEUES: readonly string[] = [
  'notification-queue',
  'call-push-queue',
  'call-timeout-queue',
  'scheduled-call-reminders',
  'bookmark-reminders',
  'proactive-nudge',
  'personalization-sync-user',
  'transcript-ready',
  'call-calendar-push',
  'meet-transcript-call',
  'recording-stitch',
  'call-transcription',
  'scheduled-messages',
  'delayed-messages',
  'message-classification',
  'radar-execution',
  'bot-execution',
  'proactive-episode',
  'email-classification',
  'auto-draft',
  'auto-assign-sweep',
  'assignment-drain',
  'assignment-reactivation',
  'ticket-reassignment',
  'presence-cleanup',
  'board-config-copy',
  'tag-generation',
  'email-fetch',
  'gmail-poll-mailbox',
  'google-calendar-sync',
  'microsoft-calendar-sync',
  'slack-migration-nightly',
  'workflows-execution',
  'conversational-flow-execution',
  'workflows-cron',
  'automations',
  'automations-schedule',
  'desk-label-backfill',
  'heic-renditions',
  'video-renditions',
  'drive-import',
  'decision-evaluation',
  ...vespaQueueNames(),
];

/**
 * Queues whose jobs each run across every workspace, so none can carry a scope token for one workspace: adds to
 * them are dropped and their processors are not started (queues/jobScopeHooks.ts).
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

const DECLARED: ReadonlySet<string> = (() => {
  const declared = new Set<string>();
  for (const name of QUEUES) {
    if (declared.has(name)) throw new Error(`Queue ${name} is defined twice in the queue registry`);
    declared.add(name);
  }
  return declared;
})();

export function isDeclaredQueue(name: string): boolean {
  return DECLARED.has(name);
}
