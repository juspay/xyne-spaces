/**
 * What the person's brain card shows (brain-ingest-review-guide.md R1-R3).
 *
 * The card is the person's only view of ingestion, so it always shows one state:
 *
 *   Waiting        "3 calls and 2 files are waiting" + their names            [Build all]
 *   Building       "Building your brain… 2 of 6 done" + ✓ / ⏳ / ✗ per item     (no button)
 *   Done           "Brain updated: 6 sources → 4 new pages, 3 updated"         [Build all] if more wait
 *   Partly failed  "5 built, 1 failed: notes.md: <reason>"                     [Retry]
 *   Stopped        "The build stopped after 3 of 6 (it ran out of time)"       [Continue]
 *   Up to date     "Your brain is up to date"
 *
 * Under any of them but Building: "Couldn't build 2 items: notes.md — <reason>" for items given up on
 * after 3 tries (brainInbox MAX_ATTEMPTS), with [Try again], which puts them back in the queue.
 *
 * This module gathers those facts; claw-auth turns them into the card (xyne-claw-shared
 * buildBrainBuildFlow). It also keeps the small per-batch record the Done / Stopped lines need:
 * which pages a batch created or updated, and how the last batch ended (Redis, 30 days).
 */
import { db } from '@/database/client';
import { redisService } from '@/services/redisService';
import { buildActivity, claimTimeOf, runningBuild } from './brainBuildLock';

/** How many given-up items the card lists at most. */
const NAMES_SHOWN = 10;
/** How long the last batch's result is kept for the card. */
const LAST_RUN_TTL_SECONDS = 30 * 24 * 60 * 60;
/** How long a batch's page record is kept (a batch never runs this long). */
const RUN_PAGES_TTL_SECONDS = 24 * 60 * 60;

export type ItemState = 'waiting' | 'building' | 'done' | 'failed';

export interface CardItem {
  name: string;
  state: ItemState;
  /** Why it failed, in plain words. */
  error?: string;
}

/** How the person's last finished batch ended. */
export interface LastRun {
  finishedAt: number;
  built: number;
  failed: CardItem[];
  /** The batch ended without finishing (out of time, or it crashed). */
  stopped: boolean;
  pagesCreated: number;
  pagesUpdated: number;
  /** How long the batch took per item (seconds), when its claim time is known: the card's "time left". */
  secondsPerItem?: number;
}

/** LastRun as Redis keeps it: which items failed, not their names (those are looked up when the card is drawn). */
type StoredRun = Omit<LastRun, 'failed'> & { failed: (NamedItem & { error: string })[] };

export interface BrainCardStatus {
  /** Items waiting for the next Build all (new or failed), by kind. */
  calls: number;
  files: number;
  /** The batch running now, item by item; absent when no build runs. */
  building?: CardItem[];
  /** What the running batch does now ("writing pages"). */
  activity?: string;
  /** The whole brain: sources built so far of all it was given. */
  progress?: { done: number; total: number };
  /** About how long what is left will take, at the last batch's pace (seconds). */
  etaSeconds?: number;
  lastRun?: LastRun;
  /** Items given up on (failed MAX_ATTEMPTS times), oldest first (at most NAMES_SHOWN). */
  gaveUp?: { name: string; error: string }[];
  /** How many items were given up on in all (gaveUp lists only the first few). */
  gaveUpCount?: number;
}

// ─── Per-batch record ─────────────────────────────────────────────────────

const runPagesKey = (runId: string) => `brain:run-pages:${runId}`;
const lastRunKey = (ownerId: string) => `brain:last-run:${ownerId}`;

/** Remember that a batch wrote a page: created (new) or updated. */
export async function recordRunPage(runId: string, pageId: string, created: boolean): Promise<void> {
  const redis = redisService.getClient();
  // The first write of a page in a batch decides: a page created then edited counts as created.
  await redis.hsetnx(runPagesKey(runId), pageId, created ? 'created' : 'updated');
  await redis.expire(runPagesKey(runId), RUN_PAGES_TTL_SECONDS);
}

/** How many pages a batch created and updated. */
async function runPageCounts(runId: string): Promise<{ created: number; updated: number }> {
  const pages = await redisService.getClient().hgetall(runPagesKey(runId));
  const kinds = Object.values(pages ?? {});
  return {
    created: kinds.filter((kind) => kind === 'created').length,
    updated: kinds.filter((kind) => kind === 'updated').length,
  };
}

/** Record how a batch ended, for the card. A batch that claimed nothing leaves the last result as it was. */
export async function saveLastRun(ownerId: string, runId: string, stopped: boolean): Promise<void> {
  const items = await db.brainInboxItem.findMany({
    where: { ownerUserId: ownerId, runId },
    select: { kind: true, fileId: true, callId: true, status: true, error: true },
  });
  if (items.length === 0) return;
  // Only items the next build retries: ones given up on are listed on their own (BrainCardStatus.gaveUp).
  const failed = items
    .filter((item) => item.status === 'failed')
    .map(({ kind, fileId, callId, error }) => ({ kind, fileId, callId, error: error ?? 'failed' }));
  const pages = await runPageCounts(runId);

  const finishedAt = Date.now();
  const claimedAt = claimTimeOf(runId);
  const lastRun: StoredRun = {
    finishedAt,
    ...(claimedAt !== null && finishedAt > claimedAt ? { secondsPerItem: Math.round((finishedAt - claimedAt) / 1000 / items.length) } : {}),
    built: items.filter((item) => item.status === 'done').length,
    failed,
    stopped,
    pagesCreated: pages.created,
    pagesUpdated: pages.updated,
  };
  await redisService.set(lastRunKey(ownerId), JSON.stringify(lastRun), LAST_RUN_TTL_SECONDS);
}

export async function readLastRun(ownerId: string): Promise<LastRun | undefined> {
  const raw = await redisService.get(lastRunKey(ownerId));
  if (!raw) return undefined;
  let run: StoredRun;
  try {
    run = JSON.parse(raw) as StoredRun;
  } catch {
    return undefined;
  }
  const names = await namesOf(run.failed);
  return { ...run, failed: run.failed.map((item) => ({ name: names.get(item) ?? 'A source', state: 'failed', error: item.error })) };
}

// ─── The card's status ────────────────────────────────────────────────────

/** Everything the person's card shows, read now. */
export async function brainCardStatus(ownerUserId: string, workspaceId: string): Promise<BrainCardStatus> {
  // 1. What waits for the next Build all: new items and failed ones (they are retried). Counted only: a file's name
  //    is sent once it matters which one it is (it is being built, or failed).
  const waiting = await db.brainInboxItem.findMany({
    where: { ownerUserId, workspaceId, status: { in: ['pending', 'failed'] } },
    select: { kind: true },
  });

  const status: BrainCardStatus = {
    calls: waiting.filter((item) => item.kind === 'call').length,
    files: waiting.filter((item) => item.kind === 'file').length,
  };

  // 2. The batch running now, if any: every item it claimed, with how far each got.
  const runId = await runningBuild(ownerUserId);
  if (runId) {
    const batch = await db.brainInboxItem.findMany({
      where: { runId },
      orderBy: { createdAt: 'asc' },
      select: { kind: true, fileId: true, callId: true, status: true, error: true },
    });
    const batchNames = await namesOf(batch);
    status.building = batch.map((item) => {
      const cardItem: CardItem = { name: batchNames.get(item) ?? 'A source', state: stateOf(item.status) };
      if ((item.status === 'failed' || item.status === 'gave-up') && item.error) cardItem.error = item.error;
      return cardItem;
    });
  }

  // 3. How the last finished batch ended.
  const lastRun = await readLastRun(ownerUserId);
  if (lastRun) status.lastRun = lastRun;

  // 4. The whole brain's progress, what the running batch does now, and the time left at the last pace.
  const byStatus = await db.brainInboxItem.groupBy({ by: ['status'], where: { ownerUserId, workspaceId }, _count: { _all: true } });
  const count = (s: string) => byStatus.find((row) => row.status === s)?._count._all ?? 0;
  // Items given up on are never built: they count neither in the progress nor in the time left.
  const total = byStatus.reduce((sum, row) => sum + row._count._all, 0) - count('gave-up');
  if (total > 0) status.progress = { done: count('done'), total };
  if (runId) {
    const activity = await buildActivity(ownerUserId);
    if (activity) status.activity = activity;
  }
  const left = total - count('done');
  if (lastRun?.secondsPerItem && left > 0) status.etaSeconds = lastRun.secondsPerItem * left;

  // 5. Items given up on after MAX_ATTEMPTS tries, with why the last try failed.
  const gaveUpCount = count('gave-up');
  if (gaveUpCount > 0) {
    const gaveUp = await db.brainInboxItem.findMany({
      where: { ownerUserId, workspaceId, status: 'gave-up' },
      orderBy: { createdAt: 'asc' },
      take: NAMES_SHOWN,
      select: { kind: true, fileId: true, callId: true, error: true },
    });
    const gaveUpNames = await namesOf(gaveUp);
    status.gaveUp = gaveUp.map((item) => ({ name: gaveUpNames.get(item) ?? 'A source', error: item.error ?? 'failed' }));
    status.gaveUpCount = gaveUpCount;
  }
  return status;
}

function stateOf(status: string): ItemState {
  if (status === 'done') return 'done';
  if (status === 'failed' || status === 'gave-up') return 'failed';
  if (status === 'building') return 'building';
  return 'waiting';
}

// ─── Item names ───────────────────────────────────────────────────────────

interface NamedItem {
  kind: string;
  fileId: string | null;
  callId: string | null;
}

/**
 * A readable name per item: a file's name in the Knowledge Base (plain text there), and a call's
 * date ("Call · 16 Dec 14:00"; call titles may be sealed, so they are not used).
 */
async function namesOf<T extends NamedItem>(items: T[]): Promise<Map<T, string>> {
  const names = new Map<T, string>();

  const fileIds = items.map((item) => item.fileId).filter((id): id is string => !!id);
  const files = fileIds.length
    ? await db.collectionItem.findMany({
        where: { fileId: { in: fileIds }, isLatest: true },
        select: { fileId: true, name: true, collectionId: true },
      })
    : [];
  // A file in a folder the person uploaded ("2026-06-17_canvas-data/transcript.txt") is named with its
  // folder, so files with the same name are told apart; one straight in uploads/ or calls/ by its name.
  const folderIds = [...new Set(files.map((file) => file.collectionId))];
  const folders = folderIds.length
    ? await db.collection.findMany({ where: { id: { in: folderIds } }, select: { id: true, name: true } })
    : [];
  const folderName = new Map(folders.map((folder) => [folder.id, folder.name]));
  const fileName = new Map<string, string>();
  for (const file of files) {
    const folder = folderName.get(file.collectionId);
    const inOwnFolder = folder && folder !== 'uploads' && folder !== 'calls';
    const name = shorten(file.name, 100);
    fileName.set(file.fileId, inOwnFolder ? `${shorten(folder, 40)}/${name}` : name);
  }

  const callIds = items.map((item) => item.callId).filter((id): id is string => !!id);
  const calls = callIds.length
    ? await db.call
        .findMany({ where: { externalId: { in: callIds } }, select: { externalId: true, startedAt: true } })
        .catch(() => [])
    : [];
  const callStart = new Map(calls.map((call) => [call.externalId, call.startedAt]));

  for (const item of items) {
    if (item.kind === 'file' && item.fileId) {
      names.set(item, fileName.get(item.fileId) ?? 'A file');
    } else if (item.kind === 'call' && item.callId) {
      const startedAt = callStart.get(item.callId);
      names.set(item, startedAt ? `Call · ${formatCallTime(startedAt)}` : 'A call');
    }
  }
  return names;
}

/** `text` in at most `most` characters: claw-auth refuses a card with a name of more than 300. */
function shorten(text: string, most: number): string {
  const characters = [...text];
  return characters.length <= most ? text : `${characters.slice(0, most - 1).join('')}…`;
}

/** "16 Dec 14:00" (UTC). */
function formatCallTime(date: Date): string {
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `${day} ${time}`;
}
