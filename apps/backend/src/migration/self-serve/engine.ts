import { PassThrough } from 'stream';
import readline from 'readline';
import { ChannelRole } from '@xyne/shared';
import { isSlackCanvasFile, slackLinkValue, slackMessageValue, type SlackMentionIds } from '@xyne/transform';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { decrypt } from '@/services/encryptionService';
import { getStorageService } from '@/services/storage';
import { createRedisClient } from '@/services/redisFactory';
import { withWaitingLock } from '@/utils/waitingLock';
import { listCustomEmojiNamesForMigration, loadSlackConversation } from '@/bypassAcl/migrationServices';
import { ingest, migrationGatewayEnabled, SourceRequestError, splitBySize, storeSourceFile } from '@/services/migrationGateway';
import { UserRepository } from '@/database/repositories/users';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { channelService } from '@/services/channelService';
import {
  findOrCreateUser,
  findOrCreateApp,
  ingestConversationSlack,
} from '@/migration/scripts/ingestConversationSlack';
import { bulkIngestConversationSlack } from '@/migration/scripts/bulkIngestConversationSlack';
import {
  ingestImportedSlackConversation,
  type ImportedSlackFile,
  type ImportedSlackMessage,
} from '@/migration/scripts/ingestImportedSlackConversation';
import {
  transformMessage,
  getUserInfo,
  isHumanMessage,
  resolveHuddleParticipantName,
  type UserInfoCache,
} from '@/migration/slack/utils/extractConversation';
import { resolveSlackMentionTargets } from '@/integrations/adapters/slack-webhook-tickets/utils/slackUserResolver';
import { nextCursor, slackApi, slackPinnedTimestamps } from '@/migration/slack/slackSource';
import { CustomEmojiRepository } from '@/database/repositories/customEmojiRepository';
import type { SlackMessage } from '@/migration/slack/utils/extractConversation';
import { postMessage } from '@/migration/slack/utils/postMessage';
import { getBotConfigByWorkspaceId } from '@/migration/slack/slackMigrationBotConfig';
import { runWithSlackOfflineReference, type SlackOfflineReference } from '@/integrations/adapters/slack-webhook-tickets/utils/slackOfflineReference';
import type { SlackFile as SlackListedFile } from '@/migration/slack/channelFiles';
import { ingestChannelLinks, type ChannelLink } from '@/migration/slack/channelLinks';
import { fetchChannelCanvases, ingestChannelCanvases, type ChannelCanvas } from '@/migration/slack/channelCanvases';
import { encryptStream, decryptStream, encryptBuffer, decryptBuffer } from './migrationCrypto';
import { getMigrationRuntimeConfig } from './migrationRuntimeConfig';
import { getMigrationWorkspaceConfig, FINAL_MESSAGE_LINK_PLACEHOLDER } from '@/migration/slack/migrationWorkspaceConfig';
import { ChannelInput, MigrationJob, MigrationType } from './types';

const PAGE = 1000;
const UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;
const FILE_DOWNLOAD_MAX_ATTEMPTS = 4;      // retry transient attachment-download failures during collection
const FILE_DOWNLOAD_RETRY_BASE_MS = 1_000; // exponential backoff base between attempts
// Refresh scans this far back so replies on threads whose parent predates the delta are still caught (matches the
// daily-sync "legacy thread replies" 30-day window). A reply on a thread older than this window isn't picked up.
const REFRESH_LOOKBACK_DAYS = 30;
const PUBLIC_CHANNELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Time a Slack call and warn (with method + context) when it runs long, so a stall points at the exact culprit.
async function timed<T>(label: string, ctx: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    const out = await fn();
    const ms = Date.now() - start;
    if (ms >= 5000) logger.warn(`[SlackMigration] slow ${label}`, { ms, ...ctx });
    return out;
  } catch (e) {
    logger.warn(`[SlackMigration] ${label} errored`, { ms: Date.now() - start, ...ctx, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

const paths = {
  manifest: (p: string) => `${p}/manifest.json`,
  format: (p: string) => `${p}/format.json`,
  users: (p: string) => `${p}/users.json`,
  conversation: (p: string, id: string) => `${p}/conversations/${id}.jsonl`,
  conversationRefresh: (p: string, id: string, runTs: number) => `${p}/conversations/${id}.r${runTs}.jsonl`,
  conversationsDir: (p: string) => `${p}/conversations/`,
  cursors: (p: string) => `${p}/cursors.json`,
  links: (p: string, id: string) => `${p}/links/${id}.json`,
  canvases: (p: string, id: string) => `${p}/canvases/${id}.json`,
  pins: (p: string, id: string) => `${p}/pins/${id}.json`,
  usergroups: (p: string) => `${p}/usergroups.json`,
  channels: (p: string) => `${p}/channels.json`,
  filesDir: (p: string) => `${p}/files/`,
  file: (p: string, fileId: string) => `${p}/files/${fileId}`,
  publicChannelsCache: (root: string, teamId: string) => `${root}/_public-channels/${teamId}.json`,
};

export interface CollectedConversation { id: string; isMpim: boolean; members: string[]; isEmpty?: boolean; }
export interface ChannelMeta { id: string; name: string; isPrivate: boolean; }

export interface DirUser { id: string; email?: string; real_name?: string; display_name?: string; is_bot?: boolean; deleted?: boolean; bot_id?: string; }

/** Where a conversation is collected to, and for which workspace (whose encryption its ingest uses). */
export interface CollectTarget { workspaceId: string; gcsPrefix: string; customEmojiNames: string[] }

/** A Slack file as a `slackMessages` record lists it: its name is a value, never a fact. */
interface SlackFileFacts {
  id: string | null;
  mimetype: string | null;
  size: number | null;
  url_private: string | null;
  url_private_download: string | null;
  hasName: boolean;
  downloadable: boolean;
}

/** A `slackMessages` record's facts (see the parser in @xyne/shared). */
interface SlackMessageFacts {
  ts: string;
  thread_ts: string | null;
  user: string | null;
  bot_id: string | null;
  subtype: string | null;
  username: string | null;
  app_name: string | null;
  botProfileName: string | null;
  reply_count: number;
  latest_reply: string | null;
  mentions: SlackMentionIds;
  huddleParticipants: string[];
  emojiNames: string[];
  files: SlackFileFacts[];
}

/** A file stored at collection: the storage object holding it (encrypted under the workspace's key when storage encryption is on). */
interface StoredSlackFile { path: string; filename: string; size: number; contentType: string }

/** A collected message: its record (`values` as their columns store them) and its files' stored copies, by index (null: not stored). */
interface CollectedRecord { facts: SlackMessageFacts; values: Record<string, string>; files: Array<StoredSlackFile | null> }

/**
 * The conversation dump's format: one line per top-level message, `{ v, message, replies }`. A
 * dump without it was collected before the migration gateway (raw Slack messages, which the
 * backend opens to ingest), and with the gateway on it must be collected again.
 */
const DUMP_FORMAT = 2;
interface CollectedLine { v: typeof DUMP_FORMAT; message: CollectedRecord; replies: CollectedRecord[] }

export const RECOLLECT_REQUIRED_MESSAGE =
  'This migration was collected before messages were imported encrypted; use "Get latest messages" to collect it again, then approve.';

/** Slack system subtypes a top-level message is dropped for (as /sync's isHumanMessage drops them). */
const isCollectedHumanMessage = (facts: SlackMessageFacts): boolean =>
  isHumanMessage(
    { subtype: facts.subtype ?? undefined, bot_id: facts.bot_id ?? undefined, user: facts.user ?? undefined, username: facts.username ?? undefined, app_name: facts.app_name ?? undefined, bot_profile: facts.botProfileName ? { name: facts.botProfileName } : undefined },
    'channel',
    [],
    true,
  );

/** Errors meaning "token can no longer read this conversation" (deactivated/left) — skipped so one dead conversation
 *  doesn't fail the migration. Everything else (rate limit, network, auth) propagates and keeps the job resumable. */
const SKIPPABLE_CONVERSATION_ERRORS = new Set(['channel_not_found', 'not_in_channel']);
const slackErrorCode = (err: unknown): string | undefined => {
  const e = err as { data?: { error?: string }; message?: string };
  return e?.data?.error ?? e?.message?.replace(/^An API error occurred:\s*/, '');
};
const isSkippableConversationError = (err: unknown): boolean =>
  SKIPPABLE_CONVERSATION_ERRORS.has(slackErrorCode(err) ?? '');

/** Newest message time in a batch (Slack ts → Date), to place a new DM channel at its real spot. */
const newestMessageDate = (messages: Array<{ externalId: string }>): Date | undefined => {
  let maxTs = 0;
  for (const m of messages) {
    const t = parseFloat(m.externalId);
    if (t > maxTs) maxTs = t;
  }
  return maxTs > 0 ? new Date(maxTs * 1000) : undefined;
};

/** Convert a YYYY-MM-DD start date to a Slack `oldest` ts (epoch seconds) for conversations.history. */
const oldestFromStartDate = (startDate?: string): string | undefined => {
  if (!startDate) return undefined;
  const ms = Date.parse(startDate);
  return Number.isNaN(ms) ? undefined : String(Math.floor(ms / 1000));
};

/**
 * Self-serve pipeline engine: collection streams Slack → GCS (never buffered), loading reuses
 * `transformMessage` + `ingestConversationSlack`. TODO: for full identity fidelity share code with
 * the validated `ingestDumpLocal` loader — see PRD §5.11.
 */
export class SlackMigrationEngine {
  /** Dedicated migration bucket isolated from app data; no fallback (fail loudly if unset).
   *  Lazy so API-only pods that never run a job don't trip it. */
  private get storage() {
    const bucket = config.gcs.migrationBucketName;
    if (!bucket) {
      throw new Error('MIGRATION_GCS_BUCKET is not configured — self-serve migration requires a dedicated bucket');
    }
    return getStorageService(bucket);
  }

  // Parallel ingest: each worker builds the offline reference + manifest ONCE per migration and reuses them across
  // every conversation it drains (instead of once per conversation). Bounded by TTL; entries fall out after a job ends.
  private readonly offlineRefCache = new Map<string, { at: number; ref: SlackOfflineReference }>();
  private readonly manifestCache = new Map<string, { at: number; convs: CollectedConversation[] }>();
  private static readonly WORKER_CACHE_TTL_MS = 30 * 60 * 1000;
  private readonly lockRedis = createRedisClient('slack-migration-ingest-lock');
  // Storage-keys already uploaded per job (listed once) so a resume skips re-fetching them from Slack.
  private readonly uploadedFiles = new Map<string, Promise<Set<string>>>();

  // Serialize writes per target channel so two jobs ingesting the same group DM don't race past dedup.
  private async withChannelLock<T>(workspaceId: string, scope: string, fn: () => Promise<T>): Promise<T> {
    return withWaitingLock(this.lockRedis, `slackmig:inglock:${workspaceId}:${scope}`, fn);
  }

  async getOfflineReference(migrationId: string, gcsPrefix: string): Promise<SlackOfflineReference> {
    let hit = this.offlineRefCache.get(migrationId);
    if (!hit || Date.now() - hit.at >= SlackMigrationEngine.WORKER_CACHE_TTL_MS) {
      hit = { at: Date.now(), ref: await this.buildOfflineReference(gcsPrefix) };
      this.offlineRefCache.set(migrationId, hit);
      this.evictStaleCache(this.offlineRefCache);
    }
    // Fresh shallow clone per call: concurrent loadConversation calls share the read-only users/groups/channels maps
    // but each gets its own object so they don't race on the mutable `createUser` field loadConversation assigns.
    return { users: hit.ref.users, groups: hit.ref.groups, channels: hit.ref.channels };
  }

  async getManifest(migrationId: string, gcsPrefix: string): Promise<CollectedConversation[]> {
    let hit = this.manifestCache.get(migrationId);
    if (!hit || Date.now() - hit.at >= SlackMigrationEngine.WORKER_CACHE_TTL_MS) {
      hit = { at: Date.now(), convs: await this.readManifest(gcsPrefix) };
      this.manifestCache.set(migrationId, hit);
      this.evictStaleCache(this.manifestCache);
    }
    return hit.convs;
  }

  async getManifestConversation(migrationId: string, gcsPrefix: string, conversationId: string): Promise<CollectedConversation | undefined> {
    return (await this.getManifest(migrationId, gcsPrefix)).find((c) => c.id === conversationId);
  }

  private evictStaleCache<T extends { at: number }>(cache: Map<string, T>): void {
    const cutoff = Date.now() - SlackMigrationEngine.WORKER_CACHE_TTL_MS;
    for (const [k, v] of cache) if (v.at < cutoff) cache.delete(k);
  }

  async collectDirectory(token: string, gcsPrefix: string): Promise<Record<string, DirUser>> {
    const cfg = await getMigrationRuntimeConfig();
    const users: Record<string, DirUser> = {};
    let cursor: string | undefined;
    do {
      const r = await slackApi<{ members?: unknown[] }>(token, 'users.list', { limit: 1000, cursor }); // large page → fewer requests, gentler on Tier-2 rate limit
      for (const u of r.members ?? []) {
        const p = (u as { profile?: { email?: string; real_name?: string; display_name?: string; bot_id?: string } }).profile ?? {};
        users[(u as { id: string }).id] = {
          id: (u as { id: string }).id, email: p.email, real_name: p.real_name,
          display_name: p.display_name, is_bot: (u as { is_bot?: boolean }).is_bot ?? false,
          deleted: (u as { deleted?: boolean }).deleted ?? false, bot_id: p.bot_id,
        };
      }
      cursor = nextCursor(r);
      if (cursor && cfg.listDelayMs > 0) await sleep(cfg.listDelayMs);
    } while (cursor);
    await this.writeJson(paths.users(gcsPrefix), users);
    return users;
  }

  async listConversations(token: string, type: MigrationType, channel?: ChannelInput): Promise<CollectedConversation[]> {
    const cfg = await getMigrationRuntimeConfig();
    if (type === MigrationType.CHANNEL) {
      if (!channel) return [];
      // Real Slack membership → synced as Xyne participants at ingest.
      const members = await this.fetchChannelMembers(token, channel.slackChannelId);
      return [{ id: channel.slackChannelId, isMpim: false, members }];
    }
    const out: CollectedConversation[] = [];
    let cursor: string | undefined;
    do {
      const r = await slackApi<{ channels?: unknown[] }>(token, 'conversations.list', { types: 'im,mpim', limit: 1000, cursor });
      for (const c of r.channels ?? []) {
        const cc = c as { id: string; is_mpim?: boolean; user?: string; is_empty?: boolean };
        // im carries the other user in `.user`; mpim (group DM) needs members fetched, else the loader drops it.
        // Slack's is_empty (never had a message) lets us skip the history call for dead DMs entirely.
        const members = cc.is_mpim ? await this.fetchChannelMembers(token, cc.id) : (cc.user ? [cc.user] : []);
        out.push({ id: cc.id, isMpim: !!cc.is_mpim, members, isEmpty: cc.is_empty });
      }
      cursor = nextCursor(r);
      if (cursor && cfg.listDelayMs > 0) await sleep(cfg.listDelayMs);
    } while (cursor);
    return out;
  }

  /** All member Slack user ids of a channel (paginated). */
  private async fetchChannelMembers(token: string, channelId: string): Promise<string[]> {
    const cfg = await getMigrationRuntimeConfig();
    const members: string[] = [];
    let cursor: string | undefined;
    try {
      do {
        const r = await slackApi<{ members?: string[] }>(token, 'conversations.members', { channel: channelId, limit: 1000, cursor });
        members.push(...(r.members ?? []));
        cursor = nextCursor(r);
        if (cursor && cfg.pageDelayMs > 0) await sleep(cfg.pageDelayMs);
      } while (cursor);
    } catch (e) {
      logger.warn('[SlackMigration] conversations.members failed — channel participants may be incomplete', {
        channelId, error: e instanceof Error ? e.message : String(e),
      });
    }
    return members;
  }

  /** What collecting for `job` needs: its workspace and prefix, and the workspace's custom emoji names. */
  async collectTarget(job: Pick<MigrationJob, 'workspaceId' | 'gcsPrefix'>): Promise<CollectTarget> {
    const customEmojiNames = await listCustomEmojiNamesForMigration(job.workspaceId).catch((e: unknown) => {
      logger.warn('[SlackMigration] custom emoji names unavailable — their shortcodes stay as text', { error: e instanceof Error ? e.message : String(e) });
      return [] as string[];
    });
    return { workspaceId: job.workspaceId, gcsPrefix: job.gcsPrefix, customEmojiNames };
  }

  /**
   * A page of Slack messages as records (`slackMessages`): through the encryption service with the
   * migration gateway on, so what people wrote comes back encrypted under the workspace's key.
   * `skipTs`: a reply page's thread parent, left out.
   */
  private async ingestMessages(target: CollectTarget, messages: unknown[], skipTs?: string): Promise<Omit<CollectedRecord, 'files'>[]> {
    if (messages.length === 0) return [];
    const context = { customEmojiNames: target.customEmojiNames, ...(skipTs ? { skipTs } : {}) };
    const results = await ingest(
      target.workspaceId,
      splitBySize(messages).map((run) => ({ parser: 'slackMessages' as const, input: { messages: run }, context })),
    );
    return results.flat().map(({ facts, values }) => ({ facts: facts as unknown as SlackMessageFacts, values }));
  }

  // sinceTs > 0 ⇒ DELTA mode (refresh): still pages the full history (to see old parents' latest_reply), but only
  // downloads/writes messages newer than sinceTs and replies added after it — everything unchanged is skipped.
  async collectConversation(token: string, conv: CollectedConversation, target: CollectTarget, startDate?: string, onProgress?: (p: { messages: number; newestTs: number; oldestTs: number }) => Promise<void>, destPath?: string, sinceTs = 0): Promise<{ messages: number; outcome: 'ok' | 'truncated' | 'skipped'; reason?: string; newestTs: number }> {
    const cfg = await getMigrationRuntimeConfig();
    const { gcsPrefix } = target;
    let oldest = oldestFromStartDate(startDate);
    if (sinceTs > 0) {
      // Delta: scan from the cursor, but never earlier than the 30-day lookback (so old-thread replies are caught) and
      // never earlier than the original startDate floor.
      const lookbackTs = Math.floor(Date.now() / 1000) - REFRESH_LOOKBACK_DAYS * 86400;
      oldest = String(Math.max(oldest ? parseFloat(oldest) : 0, Math.min(sinceTs, lookbackTs)));
    }
    // Base files (destPath undefined) always exist so the union reader can open them; snapshots (destPath set, refresh) are
    // created lazily on the first message, so a quiet DM with nothing new touches GCS zero times.
    const outPath = destPath ?? paths.conversation(gcsPrefix, conv.id);
    const io: { stream: PassThrough | null; done: Promise<unknown> | null } = { stream: null, done: null };
    const sink = (): PassThrough => {
      if (!io.stream) {
        io.stream = new PassThrough();
        io.done = this.storage.uploadStreamToPath(encryptStream(io.stream), { path: outPath, contentType: 'application/octet-stream', chunkSize: UPLOAD_CHUNK_SIZE });
      }
      return io.stream;
    };
    if (!destPath) sink(); // eager-create the base file even if empty
    let count = 0;
    let outcome: 'ok' | 'truncated' | 'skipped' = 'ok';
    let reason: string | undefined;
    // history pages newest → oldest: newestTs fixes after page 1, oldestTs marches toward window start — drives the progress bar.
    let newestTs = 0;
    let oldestTs = Infinity;
    let cursor: string | undefined;
    let page = 0;
    // Bump progressAt during a page (~5s throttle) so an attachment-heavy page doesn't trip the stall watchdog mid-download.
    let lastTouch = 0;
    const touch = async (): Promise<void> => {
      if (!onProgress || Date.now() - lastTouch < 5_000) return;
      lastTouch = Date.now();
      await onProgress({ messages: count, newestTs, oldestTs: oldestTs === Infinity ? 0 : oldestTs });
    };
    logger.debug('[SlackMigration] collecting conversation', { convId: conv.id, isMpim: conv.isMpim, members: conv.members.length });
    try {
      do {
        const r = await timed('conversations.history', { convId: conv.id, page: page + 1, cursor: !!cursor }, () =>
          slackApi<{ messages?: unknown[] }>(token, 'conversations.history', { channel: conv.id, limit: PAGE, cursor, inclusive: true, oldest }));
        page += 1;
        const records = await this.ingestMessages(target, r.messages ?? []);
        logger.debug('[SlackMigration] history page', { convId: conv.id, page, messages: records.length, running: count });
        for (const record of records) {
          const ts = parseFloat(record.facts.ts);
          const replyCount = record.facts.reply_count;
          const latestReply = parseFloat(record.facts.latest_reply ?? '0');
          const isNew = ts > sinceTs;                                  // full mode (sinceTs=0): everything is "new"
          const hasNewReplies = replyCount > 0 && latestReply > sinceTs;
          if (sinceTs > 0 && !isNew && !hasNewReplies) continue;       // delta: unchanged message → skip entirely
          // Only new top-level content pulls attachments.
          const message: CollectedRecord = isNew
            ? await this.withStoredFiles(token, record, gcsPrefix, touch)
            : { ...record, files: record.facts.files.map(() => null) };
          let replies: CollectedRecord[] = [];
          if (replyCount > 0) {
            replies = await this.fetchReplies(token, conv.id, record.facts.ts, target, sinceTs, touch);
            if (!replies.length && sinceTs > 0 && !isNew) continue;    // old thread but no NEW replies after filtering → nothing to write
          }
          if (ts > newestTs) newestTs = ts;
          for (const reply of replies) {
            const rts = parseFloat(reply.facts.ts);
            if (rts > newestTs) newestTs = rts;
          }
          if (ts > 0 && ts < oldestTs) oldestTs = ts;
          const line: CollectedLine = { v: DUMP_FORMAT, message, replies };
          sink().write(`${JSON.stringify(line)}\n`);
          count += 1;
        }
        if (onProgress) await onProgress({ messages: count, newestTs, oldestTs: oldestTs === Infinity ? 0 : oldestTs }); // live per-page progress
        cursor = nextCursor(r);
        if (cursor && cfg.pageDelayMs > 0) await sleep(cfg.pageDelayMs);
      } while (cursor);
    } catch (err) {
      if (!isSkippableConversationError(err)) throw err;
      const code = slackErrorCode(err);
      if (code === 'channel_not_found') {
        outcome = 'skipped';
        reason = 'Channel not found on Slack (deleted or inaccessible).';
      } else {
        // not_in_channel: mid-collection ⇒ truncated (keep what we have); before any page ⇒ skipped.
        outcome = count > 0 ? 'truncated' : 'skipped';
        reason = count > 0
          ? `Lost access after ~${count} messages (bot removed from the channel).`
          : 'Bot is not in the channel.';
      }
      logger.warn('[SlackMigration] conversation not fully collected', { conversationId: conv.id, error: code, outcome });
    } finally {
      io.stream?.end();
    }
    if (io.done) await io.done;
    // Fetch pins lazily — only when the conversation actually has content — so empty / no-new-activity conversations
    // never hit the rate-limited pins.list. On refresh only overwrite pins if we got some (a failed fetch can't clobber base pins).
    if (count > 0) {
      const pinned = await slackPinnedTimestamps(token, conv.id).catch(() => new Set<string>());
      if (!destPath || pinned.size > 0) await this.writeJson(paths.pins(gcsPrefix, conv.id), [...pinned]);
    }
    return { messages: count, outcome, reason, newestTs };
  }

  /**
   * Reference dumps so ingestion resolves users/groups/channels offline (no Slack). With the
   * migration gateway on, a group's description arrives encrypted for the egress proxy's lane
   * and is dropped: groups are created from their name and handle, and an existing group's
   * description is left as it is.
   */
  async collectUsergroups(token: string, gcsPrefix: string): Promise<void> {
    const groups: Record<string, unknown> = {};
    const dropDescription = migrationGatewayEnabled();
    try {
      const r = await slackApi<{ usergroups?: Array<{ id: string; description?: unknown }> }>(token, 'usergroups.list', { include_users: true });
      for (const g of r.usergroups ?? []) {
        if (!dropDescription) {
          groups[g.id] = g;
          continue;
        }
        const rest: Record<string, unknown> = { ...g };
        delete rest.description;
        groups[g.id] = rest;
      }
    } catch (e) {
      logger.warn('[SlackMigration] usergroups.list failed — mentions of usergroups will be unresolved', {
        error: e instanceof Error ? e.message : String(e),
      });
    }
    await this.writeJson(paths.usergroups(gcsPrefix), groups);
  }

  async collectChannels(token: string, gcsPrefix: string, teamId: string): Promise<void> {
    const cfg = await getMigrationRuntimeConfig();
    const channels: Record<string, ChannelMeta> = {};

    try {
      let cursor: string | undefined;
      do {
        const r = await slackApi<{ channels?: unknown[] }>(token, 'conversations.list', { types: 'private_channel', limit: 1000, cursor, exclude_archived: false });
        for (const c of r.channels ?? []) {
          const cc = c as { id: string; name?: string };
          channels[cc.id] = { id: cc.id, name: cc.name || cc.id, isPrivate: true };
        }
        cursor = nextCursor(r);
        if (cursor && cfg.listDelayMs > 0) await sleep(cfg.listDelayMs);
      } while (cursor);
    } catch (e) {
      logger.warn('[SlackMigration] conversations.list (private channels) failed — some channel mentions may be unresolved', {
        error: e instanceof Error ? e.message : String(e),
      });
    }

    const root = gcsPrefix.replace(/\/[^/]+$/, '');
    const publicChannels = await this.publicChannels(token, paths.publicChannelsCache(root, teamId), teamId);
    for (const [id, meta] of Object.entries(publicChannels)) channels[id] = meta;

    await this.writeJson(paths.channels(gcsPrefix), channels);
  }

  private async publicChannels(token: string, cachePath: string, teamId: string): Promise<Record<string, ChannelMeta>> {
    const cfg = await getMigrationRuntimeConfig();
    const cached = (await this.storage.fileExists(cachePath))
      ? await this.readJson<{ fetchedAt: number; channels: Record<string, ChannelMeta> }>(cachePath).catch(() => null)
      : null;
    if (cached && Date.now() - cached.fetchedAt < PUBLIC_CHANNELS_CACHE_TTL_MS) {
      logger.info('[SlackMigration] reusing cached public channels', { teamId, count: Object.keys(cached.channels).length });
      return cached.channels;
    }
    const channels: Record<string, ChannelMeta> = {};
    let cursor: string | undefined;
    let complete = false;
    try {
      do {
        const r = await slackApi<{ channels?: unknown[] }>(token, 'conversations.list', { types: 'public_channel', limit: 1000, cursor, exclude_archived: false });
        for (const c of r.channels ?? []) {
          const cc = c as { id: string; name?: string };
          channels[cc.id] = { id: cc.id, name: cc.name || cc.id, isPrivate: false };
        }
        cursor = nextCursor(r);
        if (cursor && cfg.listDelayMs > 0) await sleep(cfg.listDelayMs);
      } while (cursor);
      complete = true;
    } catch (e) {
      logger.warn('[SlackMigration] conversations.list (public channels) failed — using stale cache if present', {
        error: e instanceof Error ? e.message : String(e),
      });
    }
    if (complete) {
      logger.info('[SlackMigration] refreshed public channels cache', { teamId, count: Object.keys(channels).length });
      await this.writeJson(cachePath, { fetchedAt: Date.now(), channels }).catch(() => undefined);
      return channels;
    }
    return cached?.channels ?? channels;
  }

  /** A record with its downloadable files stored, in bounded-concurrency batches. `touch` fires per batch so
   *  an attachment-heavy message still signals progress (else the stall watchdog trips). */
  private async withStoredFiles(token: string, record: Omit<CollectedRecord, 'files'>, gcsPrefix: string, touch?: () => Promise<void>): Promise<CollectedRecord> {
    const cfg = await getMigrationRuntimeConfig();
    const files: Array<StoredSlackFile | null> = record.facts.files.map(() => null);
    const downloadable = record.facts.files
      .map((file, index) => ({ file, index }))
      .filter(({ file }) => file.downloadable && file.id && file.url_private);
    for (let i = 0; i < downloadable.length; i += cfg.fileConcurrency) {
      await Promise.all(
        downloadable.slice(i, i + cfg.fileConcurrency).map(async ({ file, index }) => {
          files[index] = await this.storeFile(token, file, gcsPrefix);
        }),
      );
      await touch?.();
    }
    return { ...record, files };
  }

  /** Fetch a thread's replies (excluding the parent) with their files stored. sinceTs>0 keeps only replies newer than it.
   *  `touch` signals progress per page so a huge thread doesn't look stalled. */
  private async fetchReplies(token: string, channelId: string, ts: string, target: CollectTarget, sinceTs = 0, touch?: () => Promise<void>): Promise<CollectedRecord[]> {
    const cfg = await getMigrationRuntimeConfig();
    const replies: CollectedRecord[] = [];
    let cursor: string | undefined;
    do {
      const r = await timed('conversations.replies', { channelId, ts }, () =>
        slackApi<{ messages?: unknown[] }>(token, 'conversations.replies', { channel: channelId, ts, limit: PAGE, cursor }));
      // conversations.replies answers the parent first: left out by `skipTs`.
      for (const record of await this.ingestMessages(target, r.messages ?? [], ts)) {
        if (sinceTs > 0 && parseFloat(record.facts.ts) <= sinceTs) continue; // delta: skip already-collected replies
        replies.push(await this.withStoredFiles(token, record, target.gcsPrefix, touch));
      }
      await touch?.();
      cursor = nextCursor(r);
      if (cursor && cfg.pageDelayMs > 0) await sleep(cfg.pageDelayMs);
    } while (cursor);
    return replies;
  }

  /** The stored-file references already written for a prefix (listed once) so a resume skips re-fetching them from Slack. */
  private uploadedFileSet(gcsPrefix: string): Promise<Set<string>> {
    let set = this.uploadedFiles.get(gcsPrefix);
    if (!set) {
      set = this.storage.listFiles(paths.filesDir(gcsPrefix))
        .then((files) => new Set(files.map((f) => f.name)))
        .catch(() => new Set<string>());
      this.uploadedFiles.set(gcsPrefix, set);
    }
    return set;
  }

  /**
   * Stores one Slack-hosted file where an attachment's bytes live (storeSourceFile: through the
   * egress proxy with the gateway on, so the backend never holds it), and records where under the
   * migration prefix, so a resumed collection reuses it. Its stored name is its Slack id, never its
   * real name. Null when Slack won't give it (after retrying transient failures).
   */
  private async storeFile(token: string, file: SlackFileFacts, gcsPrefix: string): Promise<StoredSlackFile | null> {
    const fileId = file.id!;
    const ref = paths.file(gcsPrefix, fileId);
    const uploaded = await this.uploadedFileSet(gcsPrefix);
    if (uploaded.has(ref)) {
      const stored = await this.readJson<StoredSlackFile>(ref).catch(() => null);
      if (stored) return stored;
    }
    const url = file.url_private_download || file.url_private!;
    // Retry transient failures (429 / 5xx / network). The token is only held during collection, so a file
    // not captured here can't be recovered at ingest. Permanent errors (403/404) skip without retry.
    for (let attempt = 1; attempt <= FILE_DOWNLOAD_MAX_ATTEMPTS; attempt++) {
      const startedAt = Date.now();
      try {
        const result = await storeSourceFile(
          { source: 'slack', url, slackToken: token },
          {
            filename: `slack-file-${fileId}`,
            contentType: file.mimetype || 'application/octet-stream',
            scopeType: 'EXTERNAL_MESSAGE',
            scopeId: gcsPrefix,
          },
          `file ${fileId}`,
        );
        const stored: StoredSlackFile = { path: result.path, filename: result.filename, size: result.size, contentType: result.contentType };
        await this.writeJson(ref, stored);
        uploaded.add(ref);
        const ms = Date.now() - startedAt;
        if (ms >= 5000) logger.warn('[SlackMigration] slow attachment download', { id: fileId, ms });
        return stored;
      } catch (e) {
        const status = e instanceof SourceRequestError ? e.status : undefined;
        const transient = status === undefined || status === 429 || status >= 500;
        if (transient && attempt < FILE_DOWNLOAD_MAX_ATTEMPTS) {
          const delay = Math.min(FILE_DOWNLOAD_RETRY_BASE_MS * 2 ** (attempt - 1), 30_000);
          logger.warn('[SlackMigration] attachment download transient failure — retrying', { id: fileId, status, attempt, delayMs: delay });
          await sleep(delay);
          continue;
        }
        // Permanent (403/404/…) or retries exhausted — skip rather than fail the conversation.
        logger.warn('[SlackMigration] attachment download failed — skipping', { id: fileId, status, attempt, error: e instanceof Error ? e.message : String(e) });
        return null;
      }
    }
    return null;
  }

  /** Build the offline Slack reference (users/groups/channels) from the collected dumps. */
  async buildOfflineReference(gcsPrefix: string): Promise<SlackOfflineReference> {
    const [usersRec, groupsRec, channelsRec] = await Promise.all([
      this.readJson<Record<string, DirUser>>(paths.users(gcsPrefix)).catch(() => ({} as Record<string, DirUser>)),
      this.readJson<Record<string, unknown>>(paths.usergroups(gcsPrefix)).catch(() => ({} as Record<string, unknown>)),
      this.readJson<Record<string, { id: string; name: string; isPrivate: boolean }>>(paths.channels(gcsPrefix)).catch(() => ({} as Record<string, { id: string; name: string; isPrivate: boolean }>)),
    ]);
    return {
      users: new Map(Object.entries(usersRec).map(([id, u]) => [id, {
        id, is_bot: u.is_bot, deleted: u.deleted,
        profile: { email: u.email, real_name: u.real_name, display_name: u.display_name, bot_id: u.bot_id },
      }])),
      groups: new Map(Object.entries(groupsRec)),
      channels: new Map(Object.entries(channelsRec)),
    };
  }

  /** Base dump + all refresh snapshots for a conversation, oldest first. */
  private async listConversationDataFiles(gcsPrefix: string, convId: string): Promise<string[]> {
    const base = paths.conversation(gcsPrefix, convId);
    const files = await this.storage.listFiles(paths.conversationsDir(gcsPrefix)).catch(() => [] as { name: string }[]);
    const snapshots = files.map((f) => f.name).filter((n) => n.includes(`/${convId}.r`) && n.endsWith('.jsonl')).sort();
    return [base, ...snapshots];
  }

  async loadConversation(job: MigrationJob, conv: CollectedConversation, ref: SlackOfflineReference, onProgress?: () => void): Promise<{ ingested: number; failed: number }> {
    const cfg = await getMigrationRuntimeConfig();
    return loadSlackConversation(this, job, conv, ref, cfg, onProgress);
  }

  /**
   * Ingests one dumped conversation into Xyne. Runs only under the job's tenant scope — reach it
   * through loadSlackConversation (bypassAcl/migrationServices).
   */
  async ingestConversation(job: MigrationJob, conv: CollectedConversation, ref: SlackOfflineReference, cfg: Awaited<ReturnType<typeof getMigrationRuntimeConfig>>, onProgress?: () => void): Promise<{ ingested: number; failed: number }> {
    const userRepo = new UserRepository();
    const channelRepo = new ChannelRepository();
    const participantRepo = new ChannelParticipantRepository();
    const cache: UserInfoCache = new Map();
    const provCache = new Map<string, { id: string; isDeactivated: boolean }>();

    const resolve = async (slackId: string): Promise<string | undefined> => {
      const u = ref.users.get(slackId) as { profile?: { email?: string; real_name?: string; display_name?: string }; is_bot?: boolean; deleted?: boolean } | undefined;
      const email = u?.profile?.email;
      if (!email || u?.is_bot) return undefined;
      const name = u?.profile?.display_name || u?.profile?.real_name || email;
      const id = await findOrCreateUser(email, name, !!u?.deleted, userRepo, provCache, job.workspaceId);
      if (id) cache.set(slackId, { userId: id, userEmail: email, userName: name, isBot: false });
      return id ?? undefined;
    };

    // Let the offline resolver create a mentioned user from their dumped email, so the mention
    // links to a real Xyne user even if they never posted / aren't a member.
    ref.createUser = async (email, name, isDeactivated) => {
      try { return await findOrCreateUser(email, name, isDeactivated, userRepo, provCache, job.workspaceId); }
      catch { return undefined; }
    };

    const isChannel = job.type === MigrationType.CHANNEL;
    // Self-DM ("notes to self") has only the owner as member — no "other" side, so otherIds resolution would wrongly drop it.
    const isSelfDm = !isChannel && conv.members.length > 0 && conv.members.every((m) => m === job.ownerSlackId);

    // DM: resolve both sides up front (bail if we can't). Channel: ingests into the pre-selected Xyne channel (resolved after empty check).
    let dmOwnerId: string | undefined;
    const dmOtherIds: string[] = [];
    if (isChannel) {
      if (!job.channelInput?.xyneChannelId) return { ingested: 0, failed: 0 };
    } else {
      dmOwnerId = job.ownerSlackId ? await resolve(job.ownerSlackId) : undefined;
      if (!dmOwnerId) return { ingested: 0, failed: 0 };
      if (!isSelfDm) {
        for (const m of conv.members) if (m !== job.ownerSlackId) { const id = await resolve(m); if (id) dmOtherIds.push(id); }
        if (dmOtherIds.length === 0) return { ingested: 0, failed: 0 };
      }
    }

    const pinnedTs = new Set(await this.readJson<string[]>(paths.pins(job.gcsPrefix, conv.id)).catch(() => []));

    // Read base dump + any refresh snapshots as a union (per-message dedup downstream drops overlaps; union means a
    // partial refresh can't lose data). Offline reference active so mentions/authors resolve from the dumps, never Slack.
    // Lines collected through the gateway's format are imported without reading what people wrote; older raw lines
    // (collected before it) are opened and transformed here, which the gateway forbids: they must be collected again.
    const dataFiles = await this.listConversationDataFiles(job.gcsPrefix, conv.id);
    const gatewayOn = migrationGatewayEnabled();
    const emojiRefs = new Map<string, { id: string; name: string } | null>();
    const { legacy: messages, imported } = await runWithSlackOfflineReference(ref, async () => {
      const legacy: SlackMessage[] = [];
      const imported: ImportedSlackMessage[] = [];
      for (const file of dataFiles) {
        const stream = await this.storage.createReadStream(file);
        const rl = readline.createInterface({ input: decryptStream(stream), crlfDelay: Infinity });
        for await (const line of rl) {
          if (!line.trim()) continue;
          let raw: unknown;
          try { raw = JSON.parse(line); } catch { continue; }
          if ((raw as { v?: unknown }).v === DUMP_FORMAT) {
            const collected = raw as CollectedLine;
            // Drop Slack system messages and env-ignored bots (matches /sync isHumanMessage); real bot content is kept.
            if (!isCollectedHumanMessage(collected.message.facts)) continue;
            imported.push(await this.importedMessage(collected, cache, pinnedTs, job.workspaceId, emojiRefs));
            continue;
          }
          if (gatewayOn) throw new Error(RECOLLECT_REQUIRED_MESSAGE);
          // Drop Slack system messages and env-ignored bots (matches /sync isHumanMessage); real bot content is kept.
          if (!isHumanMessage(raw, 'channel', [], true)) continue;
          legacy.push(await transformMessage(raw as never, (raw as { _replies?: never[] })._replies, cache, true, true, true, pinnedTs, job.workspaceId, ''));
        }
      }
      return { legacy, imported };
    });
    if (messages.length === 0 && imported.length === 0) return { ingested: 0, failed: 0 };

    // Lock the write on the resolved target channel (member-set for DMs, xyneChannelId for channels); the read above is unlocked.
    const lockScope = isChannel
      ? `ch:${job.channelInput!.xyneChannelId}`
      : isSelfDm ? `dm:${dmOwnerId}` : `dm:${[dmOwnerId!, ...dmOtherIds].sort().join(',')}`;
    return await this.withChannelLock(job.workspaceId, lockScope, async () => {
    // Channel → the requester's chosen Xyne channel. DM → find/create it (only now we know it has messages, so an empty DM never pins to the top).
    const channelId = isChannel
      ? job.channelInput!.xyneChannelId
      : isSelfDm
        ? await channelService.ensureSelfDmExists(dmOwnerId!, job.workspaceId, { indexInVespa: true }) // canonical self-DM (same as login)
        : await channelRepo.findOrCreateDMChannel(dmOwnerId!, dmOtherIds, participantRepo, job.workspaceId, { indexInVespa: true });

    if (isChannel) {
      // Slack channel creator → Xyne ADMIN (matches /sync). First, because the member loop's
      // default-role addParticipant returns existing participants unchanged, so the creator stays ADMIN.
      if (job.slackChannelCreator) {
        const creatorId = await resolve(job.slackChannelCreator);
        if (creatorId) await participantRepo.addParticipant(channelId, creatorId, ChannelRole.ADMIN).catch(() => undefined);
      }
      // Sync real Slack members (captured at collection) as participants — humans via the user dump, bots as app users. All offline.
      const botCache: UserInfoCache = new Map();
      for (const slackId of conv.members) {
        const u = ref.users.get(slackId) as { is_bot?: boolean; profile?: { real_name?: string; display_name?: string; bot_id?: string } } | undefined;
        let participantId: string | undefined;
        if (u?.is_bot && u.profile?.bot_id) {
          const botName = u.profile.display_name || u.profile.real_name || 'bot';
          participantId = await findOrCreateApp(botName, u.profile.bot_id, botCache, slackId, job.workspaceId).catch(() => undefined);
        } else {
          participantId = await resolve(slackId);
        }
        if (participantId) await participantRepo.addParticipant(channelId, participantId).catch(() => undefined);
      }
      // Members are the channel doc's search permissions; the adds above are DB writes Zero never sees, so re-feed.
      await channelRepo.queueVespaFeed(channelId, job.workspaceId);
    } else {
      // Place the new DM at its real last-message time so it never jumps to the top.
      const newest = newestMessageDate([...messages, ...imported]);
      if (newest) await channelRepo.setLastActivity(channelId, newest);
    }

    const externalSourceName = `${isChannel ? 'channelMigration' : 'dmMigration'}-${channelId}`;
    const errorDetails: string[] = [];
    if (messages.length > 0) {
      const ingestInput = {
        slackMessages: messages,
        externalSourceName,
        channelId,
        workspaceId: job.workspaceId,
        botToken: 'slack-migration-offline',
        interMessageDelayMs: cfg.messageDelayMs,
        onProgress,
      };
      // Opt-in bulk path (createMany) — off by default; A/B against the per-message path before trusting it.
      const legacyResult = cfg.bulk
        ? await bulkIngestConversationSlack(ingestInput)
        : await ingestConversationSlack(ingestInput);
      errorDetails.push(...(legacyResult.errorDetails ?? []));
    }
    if (imported.length > 0) {
      // One path for gateway-format messages: the bulk path builds content from text it reads, so it has no part here.
      const importedResult = await ingestImportedSlackConversation({
        messages: imported,
        externalSourceName,
        channelId,
        workspaceId: job.workspaceId,
        interMessageDelayMs: cfg.messageDelayMs,
        onProgress,
      });
      errorDetails.push(...(importedResult.errorDetails ?? []));
    }
    await channelRepo.recalculateLastActivityFromMessages(channelId);

    // Collected links + canvases → Xyne Link/Canvas (idempotent, non-fatal).
    const [links, canvases] = await Promise.all([
      this.readConversationLinks(job.gcsPrefix, conv.id),
      this.readConversationCanvases(job.gcsPrefix, conv.id),
    ]);
    if (links.length || canvases.length) {
      // Author: DM owner → channel creator → the migration submitter (always a valid Xyne user, so channel
      // migrations — which have no ownerSlackId — still ingest their links/canvases).
      const fallbackUserId = dmOwnerId
        ?? (job.ownerSlackId ? await resolve(job.ownerSlackId) : undefined)
        ?? (job.slackChannelCreator ? await resolve(job.slackChannelCreator) : undefined)
        ?? job.submittedByUserId;
      if (fallbackUserId) {
        const target = {
          xyneChannelId: channelId, workspaceId: job.workspaceId,
          resolveUser: (sid?: string) => (sid ? resolve(sid) : Promise.resolve(undefined)),
          fallbackUserId,
        };
        // Ingest each independently so one failing doesn't hide the other's result, and the log shows collected-vs-ingested.
        try {
          const n = await ingestChannelLinks(links, target);
          logger.info('[SlackMigration] links ingested', { convId: conv.id, collected: links.length, ingested: n });
        } catch (e) {
          logger.warn('[SlackMigration] links ingest failed', { convId: conv.id, error: e instanceof Error ? e.message : String(e) });
        }
        try {
          const n = await ingestChannelCanvases(canvases, target, getBotConfigByWorkspaceId(job.workspaceId).slackBotToken); // per-workspace bot token → rehost canvas images
          logger.info('[SlackMigration] canvases ingested', { convId: conv.id, collected: canvases.length, ingested: n });
        } catch (e) {
          logger.warn('[SlackMigration] canvases ingest failed', { convId: conv.id, error: e instanceof Error ? e.message : String(e) });
        }
      }
    }

    return { ingested: messages.length + imported.length, failed: errorDetails.length };
    });
  }

  /**
   * A collected top-level message and its thread as the importer writes them, from their records' facts
   * alone (what `transformMessage` derives from a raw message): author, pin, files with their stored copies,
   * and what the content's rendering needs (its mentions resolved offline, its huddle's names, its custom
   * emojis). Runs inside the offline reference, so nothing reaches Slack.
   */
  private async importedMessage(
    line: CollectedLine,
    cache: UserInfoCache,
    pinnedTs: Set<string>,
    workspaceId: string,
    emojiRefs: Map<string, { id: string; name: string } | null>,
  ): Promise<ImportedSlackMessage> {
    const message = await this.importedRecord(line.message, cache, pinnedTs, workspaceId, emojiRefs);
    const replies = await Promise.all(
      line.replies.map(async (reply) => ({
        ...(await this.importedRecord(reply, cache, pinnedTs, workspaceId, emojiRefs)),
        externalThreadId: reply.facts.ts,
        showInChannel: reply.facts.subtype === 'thread_broadcast',
      })),
    );
    return { ...message, externalId: line.message.facts.ts, ...(replies.length ? { replies } : {}) };
  }

  private async importedRecord(
    record: CollectedRecord,
    cache: UserInfoCache,
    pinnedTs: Set<string>,
    workspaceId: string,
    emojiRefs: Map<string, { id: string; name: string } | null>,
  ): Promise<Omit<ImportedSlackMessage, 'externalId' | 'replies'>> {
    const facts = record.facts;
    // The same token the offline transform passed: the offline reference answers every lookup, never Slack.
    const token = config.slackBotToken ?? '';
    // userInfo for any message with a user — needed to detect Slack bot-users (is_bot) posting without a bot_id.
    const userInfo = facts.user ? await getUserInfo(facts.user, cache, workspaceId, '') : {};
    const isBot = !!facts.bot_id || userInfo.isBot === true;
    const effectiveBotId = facts.bot_id || (userInfo.isBot ? facts.user : undefined) || undefined;
    const botName = isBot ? (facts.username || facts.app_name || facts.botProfileName || userInfo.userName) : undefined;

    const mentions = await resolveSlackMentionTargets(facts.mentions, token, workspaceId);
    const mentionedUserIds = [...new Set(Object.values(mentions.users).flatMap((target) => ('id' in target ? [target.id] : [])))];
    const huddleNames = (await Promise.all(facts.huddleParticipants.map((uid) => resolveHuddleParticipantName(uid, token))))
      .filter((name): name is string => !!name);

    // The files the transform kept (named, typed, sized, with a URL); attached when collection stored them.
    const files: ImportedSlackFile[] = [];
    const fileNames: string[] = [];
    facts.files.forEach((file, index) => {
      const name = record.values[slackMessageValue.fileName(index)];
      if (!file.hasName || !name || !file.mimetype || !file.url_private || !file.size) return;
      fileNames.push(name);
      const stored = record.files[index];
      if (stored) files.push({ name, mimeType: file.mimetype, storedPath: stored.path, storedFilename: stored.filename, size: stored.size });
    });

    const missing = facts.emojiNames.filter((name) => !emojiRefs.has(name));
    if (missing.length) {
      const found = await new CustomEmojiRepository().findManyByNames(missing);
      for (const name of missing) emojiRefs.set(name, found.find((emoji) => emoji.name === name) ?? null);
    }
    const emojis = facts.emojiNames.flatMap((name) => {
      const emoji = emojiRefs.get(name);
      return emoji ? [emoji] : [];
    });

    return {
      content: {
        body: record.values[slackMessageValue.body]!,
        isBotContext: !!facts.bot_id,
        mentions,
        mentionedUserIds,
        huddleNames,
        fileNames,
        emojis,
      },
      // Only human-user fields when the sender is not a bot.
      ...(!isBot && userInfo.userEmail && { userEmail: userInfo.userEmail }),
      ...(!isBot && userInfo.userName && { userName: userInfo.userName }),
      ...(!isBot && userInfo.userId && { userId: userInfo.userId }),
      ...(!isBot && userInfo.isDeactivated === true && { isDeactivated: true }),
      isPinned: pinnedTs.has(facts.ts),
      files,
      ...(effectiveBotId && { botId: effectiveBotId }),
      // botUserId only for explicit bot_id messages (links the bot app to its Slack UID).
      ...(facts.bot_id && facts.user && { botUserId: facts.user }),
      ...(botName && { botName }),
    };
  }

  /** Opt-in: post a "migrated to Xyne Spaces" notice back into Slack via the central bot token
   *  (the per-job token is already dropped by ingest time). */
  async announceMigration(job: MigrationJob): Promise<void> {
    if (job.type !== MigrationType.CHANNEL || !job.channelInput?.announceInSlack) return;
    const wsConfig = getBotConfigByWorkspaceId(job.workspaceId);
    if (!wsConfig.notificationsEnabled) return;
    const link = `<${config.frontendUrl}/${job.workspaceId}/chat/dir/${job.channelInput.xyneChannelId}|Xyne Spaces>`;
    // Prefer the full body authored in Superposition ({link} → the Xyne Spaces link). Fall back to the
    // hardcoded line + the MIGRATION_SLACK_BOT_CONFIGS suffix when no final_message is configured.
    const { final_message } = await getMigrationWorkspaceConfig(job.workspaceId);
    let text: string;
    if (final_message?.trim()) {
      text = final_message.split(FINAL_MESSAGE_LINK_PLACEHOLDER).join(link);
    } else {
      text = `<!channel> This Channel has been migrated to ${link}. Please move your conversations there only this channel will be soon archived.`;
      if (wsConfig.migrationFinalMessage) text += `\n${wsConfig.migrationFinalMessage}`;
    }
    await postMessage({
      channelId: job.channelInput.slackChannelId,
      text,
      botToken: wsConfig.slackBotToken,
    });
  }

  async deletePrefix(prefix: string): Promise<void> {
    // StorageService has no prefix-delete; enumerate and delete each object.
    const files = await this.storage.listFiles(prefix);
    for (const f of files) {
      await this.storage.deleteFile(f.name).catch((e: unknown) =>
        logger.warn('[SlackMigration] failed to delete object during cleanup', {
          name: f.name, error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  }

  decryptToken(job: MigrationJob): string {
    if (!job.encryptedToken) throw new Error('migration token missing');
    // Trim: tokens baked from a config value with a trailing newline make `Bearer <token>` an illegal HTTP header for raw fetch (files, canvases).
    return decrypt(job.encryptedToken).trim();
  }

  /** Snapshot path a refresh writes new messages to (base file stays untouched). */
  conversationRefreshPath(gcsPrefix: string, convId: string, runTs: number): string {
    return paths.conversationRefresh(gcsPrefix, convId, runTs);
  }

  /** Per-conversation last-collected message ts (epoch secs) — the delta cursor for "Get latest messages". */
  async readCursors(gcsPrefix: string): Promise<Record<string, number>> {
    // Absent on the first collection — check first so the storage layer doesn't log a scary "file does not exist".
    if (!(await this.storage.fileExists(paths.cursors(gcsPrefix)))) return {};
    return this.readJson<Record<string, number>>(paths.cursors(gcsPrefix)).catch(() => ({}));
  }
  writeCursors(gcsPrefix: string, cursors: Record<string, number>): Promise<void> {
    return this.writeJson(paths.cursors(gcsPrefix), cursors);
  }

  /**
   * Collect a conversation's links + canvases from Slack → GCS (one files.list, shared), so they survive approve→ingest.
   * Links are read as `slackLinks` records (url and title as their columns store them). Canvases are copied as HTML the
   * backend reads, so with the migration gateway on they are left out until canvas bodies are imported encrypted.
   * Fail-soft.
   */
  async collectConversationResources(token: string, convId: string, target: CollectTarget): Promise<void> {
    const files = await this.listChannelFiles(token, convId);
    const bookmarks = await slackApi<{ bookmarks?: unknown[] }>(token, 'bookmarks.list', { channel_id: convId })
      .then((r) => r.bookmarks ?? [])
      .catch((e: unknown) => {
        logger.warn('[ChannelLinks] bookmarks.list skipped (scope/membership?)', { slackChannelId: convId, error: e instanceof Error ? e.message : String(e) });
        return [] as unknown[];
      });
    const [records] = await ingest(target.workspaceId, [{ parser: 'slackLinks', input: { bookmarks, files } }]);
    const links: ChannelLink[] = (records ?? []).map(({ facts, values }) => ({
      url: values[slackLinkValue.url]!,
      title: values[slackLinkValue.title]!,
      ...(typeof facts.favicon === 'string' ? { favicon: facts.favicon } : {}),
      ...(typeof facts.slackUserId === 'string' ? { slackUserId: facts.slackUserId } : {}),
    }));
    if (links.length) await this.writeJson(paths.links(target.gcsPrefix, convId), links);
    if (migrationGatewayEnabled()) {
      if (files.some(isSlackCanvasFile)) {
        logger.warn('[SlackMigration] canvases skipped: not yet imported through the migration gateway', { convId });
      }
      return;
    }
    const canvases = await fetchChannelCanvases(token, files);
    if (canvases.length) await this.writeJson(paths.canvases(target.gcsPrefix, convId), canvases);
  }

  /** A channel's file list, paged once: canvases and external links both live here. Uploads are ignored downstream. */
  private async listChannelFiles(token: string, channelId: string): Promise<SlackListedFile[]> {
    const files: SlackListedFile[] = [];
    try {
      let cursor: string | undefined;
      do {
        const r = await slackApi<{ files?: SlackListedFile[] }>(token, 'files.list', { channel: channelId, limit: 200, cursor });
        files.push(...(r.files ?? []));
        cursor = nextCursor(r);
      } while (cursor);
    } catch (e) {
      logger.warn('[ChannelFiles] files.list skipped (membership?)', { slackChannelId: channelId, error: e instanceof Error ? e.message : String(e) });
    }
    return files;
  }

  private readConversationLinks(gcsPrefix: string, convId: string): Promise<ChannelLink[]> {
    return this.readJson<ChannelLink[]>(paths.links(gcsPrefix, convId)).catch(() => []);
  }

  private readConversationCanvases(gcsPrefix: string, convId: string): Promise<ChannelCanvas[]> {
    return this.readJson<ChannelCanvas[]>(paths.canvases(gcsPrefix, convId)).catch(() => []);
  }

  writeManifest(gcsPrefix: string, conversations: CollectedConversation[]): Promise<void> {
    return this.writeJson(paths.manifest(gcsPrefix), conversations);
  }

  readManifest(gcsPrefix: string): Promise<CollectedConversation[]> {
    return this.readJson<CollectedConversation[]>(paths.manifest(gcsPrefix));
  }

  /** Light read of the collected users dump (no Slack) — used to label skipped/truncated conversations for the UI. */
  readDirectory(gcsPrefix: string): Promise<Record<string, DirUser>> {
    return this.readJson<Record<string, DirUser>>(paths.users(gcsPrefix)).catch(() => ({} as Record<string, DirUser>));
  }

  manifestExists(gcsPrefix: string): Promise<boolean> {
    return this.storage.fileExists(paths.manifest(gcsPrefix));
  }

  /**
   * Whether every conversation dump under the prefix is in the gateway's format (DUMP_FORMAT). A collection
   * from before it holds raw messages: with the gateway on it is collected again in full (collect resume,
   * refresh) before it can be ingested.
   */
  async dumpFormatCurrent(gcsPrefix: string): Promise<boolean> {
    if (!(await this.storage.fileExists(paths.format(gcsPrefix)))) return false;
    const marker = await this.readJson<{ v?: number }>(paths.format(gcsPrefix)).catch(() => null);
    return marker?.v === DUMP_FORMAT;
  }

  /** Records that the prefix's dumps are (being) written in DUMP_FORMAT. */
  markDumpFormat(gcsPrefix: string): Promise<void> {
    return this.writeJson(paths.format(gcsPrefix), { v: DUMP_FORMAT });
  }

  /** Deletes a conversation's refresh snapshots, before it is collected again in full (its base dump is rewritten). */
  async dropConversationSnapshots(gcsPrefix: string, convId: string): Promise<void> {
    const [, ...snapshots] = await this.listConversationDataFiles(gcsPrefix, convId);
    for (const name of snapshots) {
      await this.storage.deleteFile(name).catch((e: unknown) =>
        logger.warn('[SlackMigration] failed to delete a refresh snapshot', { name, error: e instanceof Error ? e.message : String(e) }));
    }
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    const encrypted = encryptBuffer(Buffer.from(JSON.stringify(data)));
    await this.storage.uploadFileV2(encrypted, { path, contentType: 'application/octet-stream' });
  }

  private async readJson<T>(path: string): Promise<T> {
    const stream = await this.storage.createReadStream(path);
    const chunks: Buffer[] = [];
    for await (const c of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
    const plain = decryptBuffer(Buffer.concat(chunks));
    return JSON.parse(plain.toString('utf8')) as T;
  }
}
