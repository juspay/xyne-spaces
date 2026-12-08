/**
 * Notion import jobs in Redis, so History survives restarts and any API pod can answer /mine or
 * take an Approve. One JSON record per job (only the process running a phase writes it) plus a
 * per-user index. Notion tokens are never part of a job (a personal access token waits, encrypted,
 * only for the minutes the user spends on Notion's consent page).
 */
import { createRedisClient } from '@/services/redisFactory';
import type { NotionImportSummary, NotionPageAccess, NotionPageItem } from './notionCanvasImporter';

export type NotionJobStatus = 'collecting' | 'awaiting_review' | 'ingesting' | 'completed' | 'failed' | 'cancelled';

export interface NotionImportJob {
  id: string;
  userId: string;
  userEmail: string;
  workspaceId: string;
  status: NotionJobStatus;
  notionWorkspace?: string;
  notionWorkspaceId?: string; // scopes the access-removal check to pages from this Notion workspace
  log: string[];
  pages?: NotionPageItem[]; // waiting in Organise
  /** The importer's access per page they didn't create — full (OAuth), edit (a no-change write succeeded) or view. */
  access?: Record<string, NotionPageAccess>;
  summary?: NotionImportSummary;
  error?: string;
  startedAt: number;
  updatedAt: number; // also the liveness signal while collecting/ingesting
  finishedAt?: number;
  stagingPrefix?: string; // collected pages in the migration bucket, kept until ingest
}

const TTL_SECONDS = 60 * 60 * 24 * 30;
const HISTORY_LIMIT = 50;
const KEY = (id: string) => `notionmig:job:${id}`;
const USER_INDEX = (workspaceId: string, userId: string) => `notionmig:user:${workspaceId}:${userId}`;
const CLAIM = (id: string) => `notionmig:claim:${id}`;
const PENDING = (nonce: string) => `notionmig:pat:${nonce}`;
const WAITING = (workspaceId: string, pageKey: string) => `notionmig:waiting:${workspaceId}:${pageKey}`;
const WAITING_TTL_SECONDS = 60 * 60 * 24 * 90;

// A running phase saves at least this often; a job silent for longer lost its process.
export const NOTION_JOB_HEARTBEAT_MS = 30_000;
const STALE_AFTER_MS = 5 * 60_000;

let client: ReturnType<typeof createRedisClient> | null = null;
const redis = () => (client ??= createRedisClient('notion-migration-jobs'));

/** A job still "running" with no save for a while died with its process (restart, deploy, crash). */
function withLiveness(job: NotionImportJob): NotionImportJob {
  const running = job.status === 'collecting' || job.status === 'ingesting';
  if (!running || Date.now() - job.updatedAt < STALE_AFTER_MS) return job;
  return { ...job, status: 'failed', error: 'Interrupted — the server restarted while this import was running. Start it again.' };
}

export const notionJobStore = {
  async save(job: NotionImportJob): Promise<void> {
    await redis().pipeline()
      .set(KEY(job.id), JSON.stringify(job), 'EX', TTL_SECONDS)
      .zadd(USER_INDEX(job.workspaceId, job.userId), job.startedAt, job.id)
      .expire(USER_INDEX(job.workspaceId, job.userId), TTL_SECONDS)
      .exec();
  },

  async get(id: string): Promise<NotionImportJob | null> {
    const raw = await redis().get(KEY(id));
    return raw ? withLiveness(JSON.parse(raw) as NotionImportJob) : null;
  },

  /** The user's imports, newest first. */
  async listForUser(workspaceId: string, userId: string): Promise<NotionImportJob[]> {
    const ids = await redis().zrevrange(USER_INDEX(workspaceId, userId), 0, HISTORY_LIMIT - 1);
    if (!ids.length) return [];
    const raws = await redis().mget(ids.map(KEY));
    return raws.flatMap(raw => (raw ? [withLiveness(JSON.parse(raw) as NotionImportJob)] : []));
  },

  /** Exactly one Approve starts the ingest, whichever pod or click gets there first. */
  async claim(id: string): Promise<boolean> {
    return (await redis().set(CLAIM(id), '1', 'EX', TTL_SECONDS, 'NX')) === 'OK';
  },

  /**
   * The personal access token waits (encrypted, at most `ttlSeconds`) while the user
   * is on Notion's consent page — the callback may reach another pod. Read once, then gone.
   */
  async holdPersonalToken(nonce: string, sealed: string, ttlSeconds: number): Promise<void> {
    await redis().set(PENDING(nonce), sealed, 'EX', ttlSeconds);
  },
  async takePersonalToken(nonce: string): Promise<string | null> {
    const result = await redis().multi().get(PENDING(nonce)).del(PENDING(nonce)).exec();
    return (result?.[0]?.[1] as string | null | undefined) ?? null;
  },

  /** A page that failed for this user (no creator on Spaces): tell them when someone brings it in. Kept 90 days. */
  async addWaiting(workspaceId: string, pages: Array<{ key: string; title: string }>, userId: string): Promise<void> {
    if (!pages.length) return;
    const pipe = redis().pipeline();
    for (const p of pages) pipe.hset(WAITING(workspaceId, p.key), userId, p.title).expire(WAITING(workspaceId, p.key), WAITING_TTL_SECONDS);
    await pipe.exec();
  },
  /** Who was waiting for each of these pages (user id → page title), and forget them. */
  async takeWaiting(workspaceId: string, pageKeys: string[]): Promise<Map<string, Record<string, string>>> {
    const out = new Map<string, Record<string, string>>();
    if (!pageKeys.length) return out;
    const pipe = redis().multi();
    for (const key of pageKeys) pipe.hgetall(WAITING(workspaceId, key)).del(WAITING(workspaceId, key));
    const results = (await pipe.exec()) ?? [];
    pageKeys.forEach((key, i) => {
      const waiting = results[i * 2]?.[1] as Record<string, string> | undefined;
      if (waiting && Object.keys(waiting).length) out.set(key, waiting);
    });
    return out;
  },
};
