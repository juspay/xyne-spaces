import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { backfillSchema, type JobStats, type SchemaConfig } from '@/migration/vespaWorkspaceBackfill';
import type { SlackMigrationEngine } from '@/migration/self-serve/engine';
import type { MigrationJob } from '@/migration/self-serve/types';
import { asSystem, asService } from './base';

/**
 * Relocated from migration/vespaWorkspaceBackfill.ts's trigger route. Cross-workspace sweep:
 * runs above tenant scope by design.
 */
export function runVespaWorkspaceBackfillJob(
  schemas: SchemaConfig[],
  delayMs: number,
  stats: JobStats,
  jobId: string,
): Promise<void> {
  return asSystem(
    ['Workspace', 'Channel', 'Project', 'MessageAttachment', 'Canvas', 'Call', 'RCA', 'Ticket', 'Email', 'Conversation', 'User'],
    'vespa workspace backfill is a cross-workspace sweep by design',
    async () => {
      try {
        for (const sc of schemas) {
          logger.info(`[VespaBackfill] Starting backfill for schema: ${sc.schema}`);
          await backfillSchema(sc, delayMs, stats);
          logger.info(`[VespaBackfill] Completed schema: ${sc.schema}`);
        }
        logger.info(`[VespaBackfill] Job ${jobId} finished`, { ...stats });
      } catch (err) {
        stats.error = (err as Error).message;
        logger.error(`[VespaBackfill] Job ${jobId} failed:`, err);
      } finally {
        stats.running = false;
      }
    },
  );
}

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

/**
 * The workspace's custom emoji names, for a migration import's background job (a self-serve Slack
 * collection, a WhatsApp chat's reading), which has no request context: which of them a message
 * uses is a fact its ingest records, so the import inlines them without reading the message.
 */
export function listCustomEmojiNamesForMigration(workspaceId: string): Promise<string[]> {
  return asService(
    ['CustomEmoji'],
    'migration import: a Slack collection or WhatsApp chat reading runs in a background job with no request context, reading the job\'s own workspace',
    'migration-import',
    workspaceId,
    async () => (await db.customEmoji.findMany({ select: { name: true } })).map(emoji => emoji.name),
  );
}
