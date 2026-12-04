import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Migration clean-up (/migration/cleanup/...). TICKET-MIGRATION admins. ──
// Each run answers at once and continues in the background (progress in the server logs), except
// the workspace-id backfill, which answers when done.

const deactivatedCounts = {
  userGroupMappings: z.number(),
  userAssignmentStates: z.number(),
  userExpertiseMappings: z.number(),
};

const tableSummary = z.object({ processed: z.number(), updated: z.number(), skipped: z.number(), errors: z.number() });

/** `/migration/cleanup`. Key order is the mount order. */
export const cleanup = route('/cleanup', {
  /** Deletes conversations orphaned by failed migrations (`initialMessageId = 'temp'`), in one channel or all. */
  orphanConversations: {
    method: 'DELETE',
    path: '/orphan-conversations',
    /** No channel: every channel (use with care). */
    body: z.object({ channelId: z.string().min(1).optional() }),
    response: z.object({ success: z.literal(true), message: z.string(), channelId: z.string() }),
  },
  /** Removes deactivated users from every user group (a dry run, the default, only counts). */
  deactivatedUserGroupMemberships: {
    method: 'POST',
    path: '/deactivated-user-group-memberships',
    /** A dry run unless `dryRun: false`; no workspace: every workspace. */
    body: z.object({ dryRun: z.boolean().optional(), workspaceId: z.string().min(1).optional() }),
    response: z.union([
      z.object({
        success: z.literal(true),
        dryRun: z.literal(true),
        workspaceId: z.string(),
        totals: z.object(deactivatedCounts),
        perWorkspace: z.array(z.object({ workspaceId: z.string(), deactivatedUsers: z.number(), ...deactivatedCounts })),
      }),
      z.object({
        success: z.literal(true),
        dryRun: z.literal(false),
        started: z.literal(true),
        message: z.string(),
        workspaceId: z.string(),
        deactivatedUsers: z.number(),
        totals: z.object(deactivatedCounts),
      }),
    ]),
  },
  /**
   * Replaces the `@unknown group` placeholders the Slack importer left in a channel's messages
   * with the groups the original Slack messages mention. A dry run (the default) only logs.
   * Answers at once; the run continues in the background (progress in the server logs).
   */
  unknownGroupBackfill: {
    method: 'POST',
    path: '/unknown-group-backfill',
    /** One channel (`slackChannelId` + `xynespacesChannelId`) or many (`channels`: Slack → Xyne channel id). */
    body: z.object({
      slackChannelId: z.string().min(1).optional(),
      xynespacesChannelId: z.string().min(1).optional(),
      channels: z.record(z.string(), z.string()).optional(),
      dryRun: z.boolean().optional(),
      /** Conversations per batch (default 20). */
      batchSize: z.number().int().positive().optional(),
      /** Pause between batches, in ms (default 2000). */
      delayMs: z.number().int().nonnegative().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      data: z.object({
        channels: z.record(z.string(), z.string()),
        dryRun: z.boolean(),
        batchSize: z.number(),
        delayMs: z.number(),
      }),
      timestamp: z.string(),
    }),
  },
  /** Fills in `workspaceId` on conversations, messages and activities that lack it. */
  workspaceIdBackfill: {
    method: 'POST',
    path: '/workspace-id-backfill',
    /** Unlike the others, a real run unless `dryRun: true`. */
    body: z.object({
      batchSize: z.number().optional(),
      delayMs: z.number().optional(),
      dryRun: z.boolean().optional(),
      tables: z.array(z.enum(['conversations', 'messages', 'activities'])).optional(),
    }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      data: z.object({
        options: z.object({
          batchSize: z.number(),
          delayMs: z.number(),
          dryRun: z.boolean(),
          tables: z.array(z.enum(['conversations', 'messages', 'activities'])),
        }),
        summary: z.object({ conversations: tableSummary, messages: tableSummary, activities: tableSummary }),
      }),
      timestamp: z.string(),
    }),
  },
});
