import { api, derive, UnreadableString, unknownGroupMentionsTemplate, type ComposeInputs } from '@xyne/spec';
import { db } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { resolveApiGroup } from '@/integrations/adapters/slack-webhook-tickets/utils/slackUserResolver';
import { getBotConfigByWorkspaceId } from '@/migration/slack/slackMigrationBotConfig';
import { nextCursor, slackApi } from '@/migration/slack/slackSource';
import { ingest, splitBySize } from '@/services/migrationGateway';
import { runWithDekPassthrough } from '@/services/encryption';
import { composeSafe } from '@/services/encryption/sealedBuilder';
import { deriveRowFacts } from '@/zero/unreadableTransaction';

const TAG = '[UnknownGroupBackfill]';

/** Values per facts call: a batch's conversations can hold long threads. */
const FACTS_CHUNK = 200;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** What replaces a value's placeholders: the groups the original Slack text mentions, in order. */
type GroupReplacements = ComposeInputs<typeof unknownGroupMentionsTemplate>['groups'];

/**
 * The groups the original Slack message mentions (`groupMentions`: its `<!subteam^…>` ids, every
 * occurrence in order), in the order they first appear, each with how many times it does. Each is
 * found by its Slack id (a group's `slackGroupId` metadata), else resolved through Slack and
 * created; one that cannot be is left out, so its placeholders stay.
 */
async function replacementGroups(groupMentions: readonly string[], botToken: string, workspaceId: string): Promise<GroupReplacements> {
  const uniqueGroupIds = [...new Set(groupMentions)];
  if (uniqueGroupIds.length === 0) return [];

  const groupById = new Map<string, { id: string; name: string; alias: string | null; description: string | null } | null>();
  for (const slackGroupId of uniqueGroupIds) {
    const existing = await db.userGroup.findFirst({
      where: {
        workspaceId,
        metadata: { path: ['slackGroupId'], equals: slackGroupId },
      },
      select: { id: true, name: true, alias: true, description: true },
    });
    if (existing) {
      groupById.set(slackGroupId, existing);
      continue;
    }
    const xyneGroupId = await resolveApiGroup(slackGroupId, botToken, workspaceId);
    if (xyneGroupId) {
      const created = await db.userGroup.findUnique({
        where: { id: xyneGroupId },
        select: { id: true, name: true, alias: true, description: true },
      });
      groupById.set(slackGroupId, created ?? null);
    } else {
      groupById.set(slackGroupId, null);
    }
  }

  const countBySlackId = new Map<string, number>();
  for (const gid of groupMentions) {
    countBySlackId.set(gid, (countBySlackId.get(gid) ?? 0) + 1);
  }

  return uniqueGroupIds.flatMap(slackGroupId => {
    const group = groupById.get(slackGroupId);
    return group ? [{ ...group, count: countBySlackId.get(slackGroupId) ?? 1 }] : [];
  });
}

/**
 * Which of `rows` hold an `@unknown group` placeholder in `column`: the unknownGroupMention fact,
 * derived by the encryption service from the stored ciphertext (from the plaintext when client
 * encryption is off). The text never comes back.
 */
async function unknownGroupFlags(
  table: 'messages' | 'conversations',
  column: 'content' | 'initial_message_md',
  rows: readonly object[],
  workspaceId: string,
): Promise<boolean[]> {
  const spec = { [column]: { unknownGroupMention: derive.unknownGroupMention } };
  const flags: boolean[] = [];
  for (let start = 0; start < rows.length; start += FACTS_CHUNK) {
    const facts = await deriveRowFacts(table, rows.slice(start, start + FACTS_CHUNK), spec, workspaceId);
    flags.push(...facts.map(fact => fact[column]?.unknownGroupMention === true));
  }
  return flags;
}

/**
 * `stored` (a value as read, ciphertext) with its placeholders replaced: composed by the
 * encryption service, which alone reads the text (unknownGroupMentions). Null when nothing changes.
 */
async function composeReplaced(html: UnreadableString, groups: GroupReplacements, workspaceId: string): Promise<UnreadableString | null> {
  const result = await composeSafe(
    { template: unknownGroupMentionsTemplate, inputs: { html, groups }, current: html },
    { workspaceId },
  );
  return result.unchanged ? null : result.value;
}

// Reads and writes of stored text run with DEK passthrough: the database layer neither opens what
// it reads nor the row an update returns. Awaited inside the scope: a Prisma query runs when awaited.

async function writeMessageContent(messageId: string, content: UnreadableString): Promise<void> {
  await runWithDekPassthrough(async () => await db.message.update({ where: { messageId }, data: { content }, select: { messageId: true } }));
}

async function writeInitialMessageMd(conversationId: string, md: UnreadableString): Promise<void> {
  await runWithDekPassthrough(
    async () => await db.conversation.update({ where: { conversationId }, data: { initial_message_md: md }, select: { conversationId: true } }),
  );
}

/**
 * Every message of a Slack thread, following pagination cursors, as the user groups its text
 * mentions (ts → `<!subteam^…>` ids in order). Read through the migration gateway when it is on,
 * so the text reaches only the encryption service, which returns these ids as facts.
 */
async function fetchThreadGroupMentions(
  botToken: string,
  workspaceId: string,
  slackChannelId: string,
  threadTs: string,
  groupMentionsByTs: Map<string, string[]>,
): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await slackApi<{ messages?: unknown[] }>(botToken, 'conversations.replies', { channel: slackChannelId, ts: threadTs, limit: 1000, cursor });
    const calls = splitBySize(page.messages ?? []).map(run => ({ parser: 'slackGroupMentions' as const, input: { messages: run } }));
    for (const { facts } of (await ingest(workspaceId, calls)).flat()) {
      const { ts, groupIds } = facts as { ts: string; groupIds: string[] };
      groupMentionsByTs.set(ts, groupIds);
    }
    cursor = nextCursor(page);
  } while (cursor);
}

export class UnknownGroupBackfillController {
  /**
   * POST /api/migration/cleanup/unknown-group-backfill: replaces the `@unknown group`
   * placeholders the Slack importer left in a channel's messages (and their conversations'
   * `initial_message_md`) with the groups the original Slack messages mention. One channel
   * (`slackChannelId` + `xynespacesChannelId`) or many (`channels`), one after another; a dry run
   * (the default) only logs. Answers at once; the run continues in the background.
   *
   * The stored text is encrypted, so the backend never reads it: the unknownGroupMention fact
   * finds the values with a placeholder, and the unknownGroupMentions template (composed by the
   * encryption service) rewrites them. The backend handles only ids, the groups the original Slack
   * messages mention (read with the bot token through the migration gateway, which returns them as
   * facts, never the text) and the groups.
   *
   * Memory model: only conversation IDs are held across the full run. All stored values,
   * ExternalMessage records, and Slack group mentions are fetched and discarded within each batch.
   */
  static triggerBackfill = controller(api.migration.cleanup.unknownGroupBackfill, async ({ body }) => {
    const { slackChannelId, xynespacesChannelId, channels, dryRun = true, batchSize = 20, delayMs = 2_000 } = body;

    // Build a normalised map of slackChannelId → xynespacesChannelId
    const channelMap: Record<string, string> = { ...(channels ?? {}) };
    if (slackChannelId && xynespacesChannelId) {
      channelMap[slackChannelId] = xynespacesChannelId;
    }

    const entries = Object.entries(channelMap);
    if (entries.length === 0) {
      throw new ContractError(400, {
        success: false,
        error: 'Provide either channels map or slackChannelId + xynespacesChannelId',
        timestamp: new Date().toISOString(),
      });
    }

    void (async () => {
      for (let i = 0; i < entries.length; i++) {
        const [slackId, xyneId] = entries[i];
        logger.info(`${TAG} ===== Channel ${i + 1}/${entries.length}: slack=${slackId} xyne=${xyneId} =====`);
        await UnknownGroupBackfillController.runBackfill(slackId, xyneId, dryRun, batchSize, delayMs);
      }
      logger.info(`${TAG} ===== ALL ${entries.length} CHANNEL(S) COMPLETE =====`);
    })().catch(err => logger.error(`${TAG} Background job crashed:`, err));

    return {
      success: true as const,
      message: `Backfill ${dryRun ? '(dry run) ' : ''}started for ${entries.length} channel(s). batchSize=${batchSize} delayMs=${delayMs}. Check logs for progress.`,
      data: { channels: channelMap, dryRun, batchSize, delayMs },
      timestamp: new Date().toISOString(),
    };
  });

  private static async runBackfill(
    slackChannelId: string,
    xynespacesChannelId: string,
    dryRun: boolean,
    batchSize: number,
    delayMs: number,
  ): Promise<void> {
    logger.info(`${TAG} Starting backfill`, { slackChannelId, xynespacesChannelId, dryRun, batchSize, delayMs });

    // ── 1. Resolve workspace + bot config ────────────────────────────────────
    const channel = await db.channel.findUnique({
      where: { id: xynespacesChannelId },
      select: { workspaceId: true },
    });
    if (!channel) {
      logger.error(`${TAG} Channel not found: ${xynespacesChannelId}`);
      return;
    }
    const { workspaceId } = channel;

    const botConfig = getBotConfigByWorkspaceId(workspaceId);
    if (!botConfig?.slackBotToken) {
      logger.error(`${TAG} No bot token for workspace ${workspaceId}`);
      return;
    }

    // ── 2. Fetch only conversation IDs — the ONLY data held across the full run ─
    // Every conversation of the channel: which hold a placeholder is a fact of their stored text,
    // derived per batch below (the text cannot be searched).
    const allConvIds: string[] = (
      await db.conversation.findMany({
        where: { channelId: xynespacesChannelId },
        select: { conversationId: true },
      })
    ).map(c => c.conversationId);

    logger.info(`${TAG} Checking ${allConvIds.length} conversations for @unknown group`);
    if (allConvIds.length === 0) return;

    const totalBatches = Math.ceil(allConvIds.length / batchSize);
    let totalFound = 0, totalProcessed = 0, totalUpdated = 0, totalSkipped = 0, totalErrors = 0;

    // ── 3. Process strictly in batches — all data is batch-scoped → GC'd after each batch ──
    for (let batchStart = 0; batchStart < allConvIds.length; batchStart += batchSize) {
      const batchIds = allConvIds.slice(batchStart, batchStart + batchSize);
      const batchNum = Math.floor(batchStart / batchSize) + 1;

      logger.info(`${TAG} Batch ${batchNum}/${totalBatches} — loading data for ${batchIds.length} conversations`);

      // Stored values as stored (ciphertext): only the facts and the compose read them.
      const conversations = await runWithDekPassthrough(async () => await db.conversation.findMany({
        where: { conversationId: { in: batchIds } },
        select: { conversationId: true, initialMessageId: true, initial_message_md: true },
      }));
      const batchMessages = await runWithDekPassthrough(async () => await db.message.findMany({
        where: { conversationId: { in: batchIds } },
        select: { messageId: true, content: true, conversationId: true },
      }));

      const mdFlags = await unknownGroupFlags('conversations', 'initial_message_md', conversations, workspaceId);
      const initialMdWithUnknown = new Set(conversations.filter((_, index) => mdFlags[index]).map(c => c.conversationId));

      const msgMap = new Map(batchMessages.map(m => [m.messageId, m]));
      const contentFlags = await unknownGroupFlags('messages', 'content', batchMessages, workspaceId);
      const messagesWithUnknown = batchMessages.filter((_, index) => contentFlags[index]);
      const contentWithUnknown = new Set(messagesWithUnknown.map(m => m.messageId));

      // Initial messages not among the batch's messages (preview-only edge case)
      const initialIdsNotInMap = conversations
        .filter(c => initialMdWithUnknown.has(c.conversationId) && c.initialMessageId && !msgMap.has(c.initialMessageId))
        .map(c => c.initialMessageId!);

      if (initialIdsNotInMap.length > 0) {
        const extra = await runWithDekPassthrough(async () => await db.message.findMany({
          where: { messageId: { in: initialIdsNotInMap } },
          select: { messageId: true, content: true, conversationId: true },
        }));
        const extraFlags = await unknownGroupFlags('messages', 'content', extra, workspaceId);
        extra.forEach((m, index) => {
          msgMap.set(m.messageId, m);
          if (extraFlags[index]) contentWithUnknown.add(m.messageId);
        });
      }

      // The conversations with a placeholder in their preview or in any of their messages
      const withUnknown = conversations.filter(
        c => initialMdWithUnknown.has(c.conversationId) || messagesWithUnknown.some(m => m.conversationId === c.conversationId),
      );
      totalFound += withUnknown.length;

      if (withUnknown.length === 0) {
        logger.info(`${TAG} Batch ${batchNum}/${totalBatches} — no @unknown group`);
        if (batchStart + batchSize < allConvIds.length) await sleep(delayMs);
        continue;
      }

      // Fetch ExternalMessage records for the messages that may need fixing
      const idsToFetch = new Set([
        ...contentWithUnknown,
        ...withUnknown.flatMap(c => (initialMdWithUnknown.has(c.conversationId) && c.initialMessageId ? [c.initialMessageId] : [])),
      ]);
      const externalMsgs = await db.externalMessage.findMany({
        where: { messageId: { in: [...idsToFetch] } },
        select: { messageId: true, externalId: true, externalThreadId: true },
      });
      const extByMessageId = new Map(externalMsgs.map(e => [e.messageId, e]));

      // Collect unique thread timestamps needed for this batch.
      // Fall back to externalId when externalThreadId is null — reply messages whose
      // thread_ts was not stored still need their individual ts fetched from Slack.
      const uniqueThreadTs = new Set<string>();
      for (const ext of externalMsgs) {
        uniqueThreadTs.add(ext.externalThreadId ?? ext.externalId);
      }

      logger.info(`${TAG} Batch ${batchNum}/${totalBatches} — ${withUnknown.length} conversations with @unknown group, fetching ${uniqueThreadTs.size} Slack threads`);

      // Batch-scoped cache: ts → the groups the original message mentions (freed when batch ends)
      const groupMentionsByTs = new Map<string, string[]>();

      for (const threadTs of uniqueThreadTs) {
        try {
          await fetchThreadGroupMentions(botConfig.slackBotToken, workspaceId, slackChannelId, threadTs, groupMentionsByTs);
        } catch (err) {
          logger.warn(`${TAG} Failed to fetch Slack thread ts=${threadTs}`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        // Small gap between Slack API calls to stay within Tier-3 rate limits
        await sleep(200);
      }

      logger.info(`${TAG} Batch ${batchNum}/${totalBatches} — cached ${groupMentionsByTs.size} Slack messages, processing`);

      // ── Process conversations in this batch ─────────────────────────────────
      for (const conv of withUnknown) {
        try {
          totalProcessed++;

          const hasInitialUnknown = initialMdWithUnknown.has(conv.conversationId);

          const messageIdsToFix = new Set<string>(
            messagesWithUnknown
              .filter(m => m.conversationId === conv.conversationId)
              .map(m => m.messageId),
          );
          if (hasInitialUnknown && conv.initialMessageId) {
            messageIdsToFix.add(conv.initialMessageId);
          }

          if (messageIdsToFix.size === 0) { totalSkipped++; continue; }

          let conversationUpdated = false;
          let initialMdComposed = false;

          for (const messageId of messageIdsToFix) {
            const msgData = msgMap.get(messageId);
            if (!msgData?.content || !contentWithUnknown.has(messageId)) continue;

            const ext = extByMessageId.get(messageId);
            if (!ext) {
              logger.warn(`${TAG} No ExternalMessage for messageId=${messageId}`);
              continue;
            }

            const groupMentions = groupMentionsByTs.get(ext.externalId);
            if (!groupMentions) {
              logger.warn(`${TAG} No cached Slack message for messageId=${messageId} (ts=${ext.externalId})`);
              continue;
            }

            if (dryRun) {
              logger.info(`${TAG} DRY RUN: messageId=${messageId} groupIds=${[...new Set(groupMentions)].join(', ')}`);
              conversationUpdated = true;
              continue;
            }

            const groups = await replacementGroups(groupMentions, botConfig.slackBotToken, workspaceId);
            const updatedContent = await composeReplaced(msgData.content, groups, workspaceId);
            if (!updatedContent) continue;

            await writeMessageContent(messageId, updatedContent);
            logger.info(`${TAG} Updated message ${messageId}`);
            conversationUpdated = true;

            // Sync initial_message_md when this message is the initial message
            if (messageId === conv.initialMessageId && hasInitialUnknown && conv.initial_message_md) {
              const updatedInitialMd = await composeReplaced(conv.initial_message_md, groups, workspaceId);
              if (updatedInitialMd) {
                await writeInitialMessageMd(conv.conversationId, updatedInitialMd);
                logger.info(`${TAG} Updated initial_message_md for conversation ${conv.conversationId}`);
              }
              initialMdComposed = true;
            }
          }

          // Edge case: @unknown only in initial_message_md (message content already fixed)
          if (!dryRun && hasInitialUnknown && !initialMdComposed && conv.initial_message_md && conv.initialMessageId) {
            const ext = extByMessageId.get(conv.initialMessageId);
            if (ext) {
              const groupMentions = groupMentionsByTs.get(ext.externalId);
              if (groupMentions) {
                const groups = await replacementGroups(groupMentions, botConfig.slackBotToken, workspaceId);
                const updatedInitialMd = await composeReplaced(conv.initial_message_md, groups, workspaceId);
                if (updatedInitialMd) {
                  await writeInitialMessageMd(conv.conversationId, updatedInitialMd);
                  conversationUpdated = true;
                  logger.info(`${TAG} Updated initial_message_md (standalone) for conversation ${conv.conversationId}`);
                }
              }
            }
          }

          if (conversationUpdated) totalUpdated++;
          else totalSkipped++;
        } catch (error) {
          totalErrors++;
          logger.error(`${TAG} Error processing conversation ${conv.conversationId}:`, error);
        }
      }

      // conversations, batchMessages, msgMap, externalMsgs, groupMentionsByTs
      // all go out of scope here → GC'd before next batch
      logger.info(`${TAG} Batch ${batchNum}/${totalBatches} done — found=${totalFound} processed=${totalProcessed} updated=${totalUpdated} skipped=${totalSkipped} errors=${totalErrors}`);

      if (batchStart + batchSize < allConvIds.length) await sleep(delayMs);
    }

    logger.info(`${TAG} BACKFILL COMPLETE`, { totalFound, totalProcessed, totalUpdated, totalSkipped, totalErrors, dryRun });
  }
}
