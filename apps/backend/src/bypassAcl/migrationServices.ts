import type { SlackMigrationEngine } from '@/migration/self-serve/engine';
import type { MigrationJob } from '@/migration/self-serve/types';
import { asService } from './base';

/**
 * Relocated from migration/self-serve/engine.ts's loadConversation. Self-serve Slack migration
 * job → no request context; ingest writes (users, channels, participants, conversations) need
 * workspaceId stamped from the migration job's own workspace.
 */
export function loadSlackConversation(
  engine: SlackMigrationEngine,
  job: MigrationJob,
  conv: Parameters<SlackMigrationEngine['ingestConversation']>[1],
  ref: Parameters<SlackMigrationEngine['ingestConversation']>[2],
  cfg: Parameters<SlackMigrationEngine['ingestConversation']>[3],
  onProgress?: () => void,
): Promise<{ ingested: number; failed: number }> {
  return asService(
    ['User', 'Channel', 'ChannelParticipant', 'Conversation', 'Message'],
    'self-serve slack migration: background job has no request context, ingest writes stamped from the job\'s own workspace',
    'slack-migration',
    job.workspaceId,
    () => engine.ingestConversation(job, conv, ref, cfg, onProgress),
  );
}
