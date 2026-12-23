/**
 * The build run's writes into a person's Brain (brain-ingest-flow.md, steps D–E). Each write is a
 * Knowledge Base file stored from a sealed field the backend never opens (uploadSealedFile),
 * then queued for the file worker, which indexes it into the brain's schemas (brainIndexer.ts).
 */
import { IngestionStatus } from '@xyne/shared';
import {
  BUILD_FAILURES,
  checkPageGraph,
  sourceIdOf,
  TASK_ID_RE,
  taskFileName,
  TASKS_FOLDER,
  type BrainPageFields,
  type BrainTaskFields,
  type BuildFailure,
  type PageGraphProblems,
} from '@xyne/brain-core';
import type { UnreadableString } from '@xyne/spec';
import { randomBytes } from 'node:crypto';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { CollectionRepository } from '@/database/repositories/collectionRepository';
import { vespaQueue } from '@/queues/vespaQueue';
import { callShareService } from '@/services/callShareService';
import { uploadSealedFile } from '@/services/storage';
import { SubApp } from '@/vespa/src/types';
import { logger } from '@/utils/logger';
import { ensureBrainCollection } from '@/bypassAcl/brainServices';
import { claimPending, countNotYetBuilt, finishItem, finishRun, notifyInboxChanged } from './brainInbox';
import {
  claimTimeOf,
  clearBuildActivity,
  countBuildWrite,
  keepBuildAlive,
  releaseBuildLock,
  runningBuild,
  setBuildActivity,
  takeBuildLock,
} from './brainBuildLock';
import { readLastRun, recordRunPage, saveLastRun } from './brainCardStatus';
import type { BrainFolders } from './brainCollection';
import { askedPageId, pageFileName, pageIdOf, taskIdOf } from './brainPageIds';
import { savePageRow, saveTaskRow } from './brainPageRow';
import type { SealedName } from './brainPersonKeys';
import { findSources } from './brainSourceLookup';

export class BrainWriteError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const collections = new CollectionRepository();

/** A chat note's file name (@xyne/brain-core chatNoteFileName): the date and a code, nothing readable. */
const CHAT_FILE_NAME_RE = /^\d{4}-\d{2}-\d{2} chat-[0-9a-f]{8}\.md$/;

/** Start a build batch: take the build lock and claim up to BUILD_BATCH_SIZE waiting items. */
export async function claimBuild(userId: string, workspaceId: string) {
  // `br_<claim time, base 36>_<random>`: endBuildRun tells which run a batch belongs to by its claim time.
  const runId = `br_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`;
  if (!(await takeBuildLock(userId, runId))) return { busy: true as const };

  // Holding the lock means no build is running: items an earlier build left at `building` (it died
  // without finishing) are claimed again with the pending ones.
  const items = await claimPending(userId, workspaceId, runId);
  if (!items.length) await releaseBuildLock(userId, runId);
  // The card switches to "Building… 0 of N · reading sources" now, not only when the first item is done.
  else {
    await setBuildActivity(userId, 'reading sources');
    await notifyInboxChanged(userId, workspaceId);
  }
  logger.info('[brain] build claimed', { userId, runId, items: items.length });

  // What the agent needs besides the items: whose brain it is, today, and the tree it files pages under.
  const ownerName = await ownerNameOf(userId);
  const containers = await db.brainPage.findMany({
    where: { ownerUserId: userId, workspaceId, kind: { in: ['product', 'project', 'track'] } },
    select: { pageId: true, pageSlug: true, kind: true, partOf: true },
  });

  return {
    busy: false as const,
    runId,
    items: items.map((i) => ({ id: i.id, kind: i.kind as 'file' | 'call', sourceId: i.sourceId, callId: i.callId })),
    ...(ownerName ? { ownerName } : {}),
    today: new Date().toISOString().slice(0, 10),
    containers: containers.map(({ pageId, pageSlug, ...container }) => ({ page: pageId, slug: pageSlug, ...container })),
  };
}

/** The person's name, for "this brain belongs to …"; undefined when it isn't readable here (stored sealed). */
async function ownerNameOf(userId: string): Promise<string | undefined> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { name: true } }).catch(() => null);
  return typeof user?.name === 'string' && user.name.trim() ? user.name.trim() : undefined;
}

/**
 * End one build batch: mark its items done or failed and release the build lock.
 * Returns how many items still wait to be built (the person's next Build all builds them).
 */
export async function finishBuild(
  userId: string,
  workspaceId: string,
  runId: string,
  ok: boolean,
  reason?: BuildFailure,
): Promise<{ waiting: number }> {
  await finishRun(userId, runId, { ok, ...(reason ? { error: BUILD_FAILURES[reason] } : {}) });
  await saveLastRun(userId, runId, false);
  await releaseBuildLock(userId, runId);
  await clearBuildActivity(userId);
  // The card shows the batch's result now that the lock is released.
  await notifyInboxChanged(userId, workspaceId);

  const waiting = await countNotYetBuilt(userId, workspaceId);
  logger.info('[brain] build finished', { userId, runId, ok, waiting });
  return { waiting };
}

/**
 * One item of the running batch is built (or failed), so the card can show progress ("2 of 6
 * done"), and a batch that stops halfway redoes only what is left.
 */
export async function finishBuildItem(userId: string, runId: string, itemId: string, ok: boolean, reason?: BuildFailure): Promise<void> {
  await keepBuildAlive(userId);
  const updated = await finishItem(userId, runId, itemId, ok, reason && BUILD_FAILURES[reason]);
  if (!updated) throw new BrainWriteError(404, `Item ${itemId} is not in batch ${runId}`);
}

/**
 * Builds that ended without finishing: their lock lapsed (out of time, the 6 h token expired, a
 * crash) while items are still `building`. Marks those items failed with a plain reason, so the card
 * says the build stopped and the next Build all continues. Run every few minutes by the worker.
 */
export async function sweepStoppedBuilds(): Promise<void> {
  const stuck = await db.brainInboxItem.findMany({
    where: { status: 'building' },
    distinct: ['runId'],
    select: { runId: true, ownerUserId: true },
  });
  for (const batch of stuck) {
    if (!batch.runId) continue;
    // Still running: its lock is held.
    if ((await runningBuild(batch.ownerUserId)) === batch.runId) continue;

    await finishRun(batch.ownerUserId, batch.runId, { ok: false, error: STOPPED_REASON });
    await saveLastRun(batch.ownerUserId, batch.runId, true);
    await clearBuildActivity(batch.ownerUserId);
    logger.info('[brain] stopped build swept', { owner: batch.ownerUserId, runId: batch.runId });
  }
}

/** How far the claw-auth and backend clocks may differ. */
const CLOCK_SKEW_MS = 60_000;

/** Record what the running batch does now; the card shows it when it changes (only while a build runs). */
async function noteActivity(userId: string, workspaceId: string, activity: string): Promise<void> {
  if (!(await runningBuild(userId))) return;
  if (await setBuildActivity(userId, activity)) await notifyInboxChanged(userId, workspaceId);
}

/** What the card says about items a stopped build left unfinished. */
const STOPPED_REASON = 'the build stopped before finishing it';

/**
 * The person's build run ended, however it ended (claw-auth says so when the run's result comes
 * back or its recovery gives up; R17). A batch the run left holding the build lock, because it never
 * called finish-build, is stopped now: its unfinished items are marked failed with STOPPED_REASON
 * and the lock is freed. The card then shows Continue within seconds, instead of after the lock
 * lapses and the sweep runs. A run that finished its batch holds no lock, so nothing changes.
 */
export async function endBuildRun(
  userId: string,
  workspaceId: string,
  /** When the run that ended started (ms): a batch claimed before it belongs to another run and stays. */
  runStartedAt?: number,
  /** The person pressed Stop: the items it left unfinished don't lose a try. */
  stoppedByPerson = false,
): Promise<{ stopped: boolean; waiting: number; lastBatchFailed: boolean }> {
  // 1. The batch still holding the lock, if the run that ended claimed it: it ended without finishing it.
  const held = await runningBuild(userId);
  const claimedAt = held ? claimTimeOf(held) : null;
  const ofThisRun = held !== null && (runStartedAt === undefined || claimedAt === null || claimedAt >= runStartedAt - CLOCK_SKEW_MS);
  const runId = ofThisRun ? held : null;
  if (runId) {
    await finishRun(userId, runId, { ok: false, error: STOPPED_REASON, stoppedByPerson });
    await saveLastRun(userId, runId, true);
    await releaseBuildLock(userId, runId);
    await clearBuildActivity(userId);
    logger.info('[brain] build run ended without finishing its batch', { userId, runId });
  }

  // Always: the card may still say Building (its last update came while the run was going).
  await notifyInboxChanged(userId, workspaceId);

  // 2. What still waits, and whether the last batch had failures (a chained build stops on them).
  const waiting = await countNotYetBuilt(userId, workspaceId);
  const lastRun = await readLastRun(userId);
  const lastBatchFailed = (lastRun?.failed.length ?? 0) > 0;
  return { stopped: runId !== null, waiting, lastBatchFailed };
}

/** The most files one batch may write: far above what 6 sources need, so only a run that went wrong meets it. */
const MAX_BATCH_WRITES = 500;

/**
 * Every write is part of a running batch, which Build all starts: without one, nothing changes this Brain. Also keeps the
 * batch's lock, and counts the write.
 */
async function requireRunningBuild(userId: string): Promise<string> {
  const runId = await runningBuild(userId);
  if (!runId) throw new BrainWriteError(409, 'No build of this brain is running: pages, tasks and calls are saved only between spaces-brain-start-build and spaces-brain-finish-build');
  if ((await countBuildWrite(runId)) > MAX_BATCH_WRITES) {
    throw new BrainWriteError(429, `This batch has written ${MAX_BATCH_WRITES} files, the most one may: finish it with spaces-brain-finish-build`);
  }
  await keepBuildAlive(userId);
  return runId;
}

/**
 * Refuse a write citing a source that isn't in the Brain, before anything is saved: the ids are stored readable, so a made-up one
 * must not get there. Sources the page or task cited already may have been deleted since (`before`, its row).
 */
async function requireKnownSources(brain: BrainFolders, userId: string, pageId: string, cited: string[]): Promise<void> {
  const ids = [...new Set(cited.filter(Boolean))];
  const found = await findSources(brain.root.id, sourceFoldersIn(brain), ids);
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length === 0) return;
  const before = await db.brainPage.findUnique({ where: { ownerUserId_pageId: { ownerUserId: userId, pageId } }, select: { sourceIds: true, createdFrom: true } });
  const unknown = missing.filter((id) => !before?.sourceIds.includes(id) && before?.createdFrom !== id);
  if (unknown.length > 0) throw new BrainWriteError(400, `Not sources of this brain: ${unknown.slice(0, 10).join(', ')}. Cite the source ids you were given`);
}

/** The ids of the Brain's source folders. */
const sourceFoldersIn = (brain: BrainFolders): string[] =>
  Object.entries(brain.byPath)
    .filter(([path]) => path === 'sources' || path.startsWith('sources/'))
    .map(([, id]) => id);

/** A new file in a Brain folder, or a new version of the file already there under that name. */
async function writeFile(args: {
  userId: string;
  workspaceId: string;
  rootId: string;
  folderId: string;
  fileName: string;
  /** What people see the file as, sealed, where `fileName` is only an id (the attachment's name; a list shows it). */
  shownName?: UnreadableString;
  /** The file's whole text as base64, sealed. */
  file: UnreadableString;
  /** Required to replace an existing file: its current version (409 otherwise). */
  baseVersion?: number;
  /** If the file already exists, keep it and write nothing (a call source is written once per call). */
  keepExisting?: boolean;
}): Promise<{ fileId: string; version: number; created: boolean }> {
  const existing = await db.collectionItem.findFirst({
    where: { collectionId: args.folderId, name: args.fileName, isLatest: true, deletedAt: null },
    select: { id: true, fileId: true, versionNumber: true },
  });
  if (existing && args.keepExisting) {
    return { fileId: existing.fileId, version: existing.versionNumber, created: false };
  }
  // Replacing a file needs its current version, so a write based on an old read is refused.
  if (existing && args.baseVersion !== existing.versionNumber) {
    const current = existing.versionNumber;
    throw new BrainWriteError(409, `${args.fileName} is at version ${current}; read it again and write with baseVersion ${current}`);
  }
  if (!existing && args.baseVersion !== undefined) {
    throw new BrainWriteError(409, `${args.fileName} doesn't exist yet; write it without baseVersion`);
  }
  // The encryption service opens the value and seals it as a file under the workspace's storage key; nothing here reads it.
  const stored = await uploadSealedFile({ kind: 'value', value: args.file }, args.workspaceId, {
    filename: args.fileName,
    contentType: 'text/markdown',
    scopeType: 'collection',
    scopeId: args.folderId,
    metadata: { originalName: args.fileName, uploadedAt: new Date().toISOString() },
  });
  let fileId: string;
  let version: number;
  if (existing) {
    const item = await collections.createItemVersion({
      currentItemId: existing.id,
      storageKey: stored.path,
      mimeType: 'text/markdown',
      fileSize: BigInt(stored.size),
      uploadedById: args.userId,
      workspaceId: args.workspaceId,
      ingestionStatus: IngestionStatus.PENDING,
      ...(args.shownName ? { shownName: args.shownName } : {}),
    });
    fileId = item.fileId;
    version = item.versionNumber;
  } else {
    const item = await collections.createFileItem({
      rootCollectionId: args.rootId,
      collectionId: args.folderId,
      name: args.fileName,
      storageKey: stored.path,
      mimeType: 'text/markdown',
      fileSize: stored.size,
      ownerId: args.userId,
      workspaceId: args.workspaceId,
      ingestionStatus: IngestionStatus.PENDING,
      ...(args.shownName ? { shownName: args.shownName } : {}),
    });
    fileId = item.fileId;
    version = item.versionNumber;
  }
  // The job names its workspace: the file worker runs a job without one unscoped, and the ACL layer refuses its reads.
  await vespaQueue.addJob({ schema: 'file', docId: fileId, jobType: 'feed', userId: args.userId, workspaceId: args.workspaceId, app: SubApp.COLLECTIONS });
  return { fileId, version, created: !existing };
}

/** A call's source text, into Brain/sources/calls. The person must be in the call's audience. */
export async function writeCallSource(args: {
  userId: string;
  workspaceId: string;
  callId: string;
  fileName: string;
  file: UnreadableString;
}): Promise<{ sourceId: string; fileId: string; created: boolean }> {
  await requireRunningBuild(args.userId);
  await noteActivity(args.userId, args.workspaceId, 'adding calls');
  const call = await repositories.calls.findByExternalId(args.callId);
  if (!call) throw new BrainWriteError(404, 'Call not found');
  if (!(await callShareService.isCallAudience(call, args.userId))) {
    throw new BrainWriteError(403, 'You were not in this call');
  }
  const brain = await ensureBrainCollection(args.userId, args.workspaceId);
  const r = await writeFile({
    userId: args.userId,
    workspaceId: args.workspaceId,
    rootId: brain.root.id,
    folderId: brain.byPath['sources/calls']!,
    fileName: args.fileName,
    file: args.file,
    keepExisting: true,
  });
  // The source id is the stored file's (sourceIdOf(fileId, version)): the run cites it in footnotes.
  return { sourceId: sourceIdOf(r.fileId, r.version), fileId: r.fileId, created: r.created };
}

/**
 * A note Ask AI saved from a chat (the person approved it), into Brain/sources/chats. Its file job indexes
 * it and puts it in the inbox for the person's next Build all, as an upload. The same note again is the
 * same file (its name comes from its text), so it is kept, not written twice.
 */
export async function writeChatSource(args: {
  userId: string;
  workspaceId: string;
  fileName: string;
  markdown: UnreadableString;
}): Promise<{ sourceId: string; fileId: string; created: boolean }> {
  if (!CHAT_FILE_NAME_RE.test(args.fileName)) throw new BrainWriteError(400, 'A chat note file name is "<date> chat-<code>.md"');
  const brain = await ensureBrainCollection(args.userId, args.workspaceId);
  const r = await writeFile({
    userId: args.userId,
    workspaceId: args.workspaceId,
    rootId: brain.root.id,
    folderId: brain.byPath['sources/chats']!,
    fileName: args.fileName,
    markdown: args.markdown,
    keepExisting: true,
  });
  return { sourceId: sourceIdOf(r.fileId, r.version), fileId: r.fileId, created: r.created };
}

/** Save a written file's row with it. The file's job is already queued and fills the row too, so if this fails the write still counts. */
async function saveRowNow(userId: string, id: string, save: () => Promise<unknown>): Promise<void> {
  try {
    await save();
  } catch (error) {
    logger.error('[brain] row not saved with its file; the file job will', { userId, id, error });
  }
}

/**
 * One task, into Brain/tasks/<taskId>.md, and its brain_pages row (Open work has it at once). The text arrives sealed (Claw renders it from the task as
 * find-task returned it, plus the change) and is stored without being opened. A task that exists
 * needs its current version (`baseVersion`), so a change based on an old read is refused.
 */
export async function writeTask(args: {
  userId: string;
  workspaceId: string;
  taskId: string;
  file: UnreadableString;
  taskText: UnreadableString;
  ticket: UnreadableString;
  owner: SealedName;
  for: SealedName;
  fields: BrainTaskFields;
  baseVersion?: number;
}): Promise<{ taskId: string; version: number }> {
  await requireRunningBuild(args.userId);
  await noteActivity(args.userId, args.workspaceId, 'recording tasks');
  if (!TASK_ID_RE.test(args.taskId)) throw new BrainWriteError(400, 'taskId must look like t_0123456789ab');
  const brain = await ensureBrainCollection(args.userId, args.workspaceId);
  await requireKnownSources(brain, args.userId, pageIdOf(args.userId, args.taskId), [args.fields.createdFrom, args.fields.firstSourceId, ...args.fields.sourceIds]);
  const written = await writeFile({
    userId: args.userId,
    workspaceId: args.workspaceId,
    rootId: brain.root.id,
    folderId: brain.byPath[TASKS_FOLDER]!,
    fileName: taskFileName(args.taskId),
    file: args.file,
    ...(args.baseVersion !== undefined ? { baseVersion: args.baseVersion } : {}),
  });
  await saveRowNow(args.userId, args.taskId, () =>
    saveTaskRow({
      ownerId: args.userId,
      workspaceId: args.workspaceId,
      fileId: written.fileId,
      fileVersion: written.version,
      taskId: args.taskId,
      fields: args.fields,
      owner: args.owner,
      for: args.for,
      taskText: args.taskText,
      ticket: args.ticket,
    }),
  );
  return { taskId: args.taskId, version: written.version };
}

/** The id of the task with this digest (the `brainTaskDigest` fact), for a new task. */
export const newTaskId = (userId: string, digest: string): string => taskIdOf(userId, digest);

/** The current version of each of these tasks that exists (to write a change with `baseVersion`). */
export async function taskVersions(userId: string, workspaceId: string, taskIds: string[]) {
  await keepBuildAlive(userId);
  const brain = await ensureBrainCollection(userId, workspaceId);
  const files = await db.collectionItem.findMany({
    where: {
      collectionId: brain.byPath[TASKS_FOLDER]!,
      name: { in: taskIds.map(taskFileName) },
      isLatest: true,
      deletedAt: null,
    },
    select: { name: true, versionNumber: true },
  });
  return files.map((file) => ({ taskId: file.name.replace(/\.md$/, ''), version: file.versionNumber }));
}

/**
 * One page, into Brain/wiki/<type>/<page id>.md, and its brain_pages row, so the rest of the build (links,
 * generated sections) sees the page at once. Search has it after the file job.
 */
export async function writePage(args: {
  userId: string;
  workspaceId: string;
  /** The page: its slug's digest, and the slug itself, which is only stored. */
  digest: string;
  slug: UnreadableString;
  type: 'thing' | 'event';
  file: UnreadableString;
  title: UnreadableString;
  oneLiner: UnreadableString;
  /** Digests of the people the page names (brainPageRow.ts savePageRow). */
  people: string[];
  owner: SealedName;
  fields: BrainPageFields;
  baseVersion?: number;
}): Promise<{ pageId: string; fileId: string; version: number }> {
  const runId = await requireRunningBuild(args.userId);
  await noteActivity(args.userId, args.workspaceId, 'writing pages');
  const brain = await ensureBrainCollection(args.userId, args.workspaceId);
  const pageId = pageIdOf(args.userId, args.digest);

  // A slug is one page: a page that exists as the other type keeps its type (one file, one index entry).
  const otherType = args.type === 'thing' ? 'event' : 'thing';
  const asOtherType = await db.collectionItem.findFirst({
    where: { collectionId: brain.byPath[`wiki/${otherType}`]!, name: pageFileName(pageId), isLatest: true, deletedAt: null },
    select: { id: true },
  });
  if (asOtherType) {
    throw new BrainWriteError(409, `This page is already a ${otherType} page; write it with type "${otherType}"`);
  }

  await requireKnownSources(brain, args.userId, pageId, args.fields.sourceIds);

  const r = await writeFile({
    userId: args.userId,
    workspaceId: args.workspaceId,
    rootId: brain.root.id,
    folderId: brain.byPath[`wiki/${args.type}`]!,
    fileName: pageFileName(pageId),
    shownName: args.slug,
    file: args.file,
    ...(args.baseVersion !== undefined ? { baseVersion: args.baseVersion } : {}),
  });
  await saveRowNow(args.userId, pageId, () =>
    savePageRow({
      ownerId: args.userId,
      workspaceId: args.workspaceId,
      fileId: r.fileId,
      fileVersion: r.version,
      digest: args.digest,
      slug: args.slug,
      type: args.type,
      fields: args.fields,
      people: args.people,
      owner: args.owner,
      title: args.title,
      oneLiner: args.oneLiner,
    }),
  );
  // For the card's "4 new pages, 3 updated".
  await recordRunPage(runId, pageId, r.created);
  return { pageId, fileId: r.fileId, version: r.version };
}

/** Which of these pages (`brainRefs`: digests or ids) are in the person's brain, with each one's current version. `n`: its place in `refs`. */
export async function pageVersions(userId: string, workspaceId: string, refs: string[]) {
  await keepBuildAlive(userId);
  const brain = await ensureBrainCollection(userId, workspaceId);
  const folders = { thing: brain.byPath['wiki/thing']!, event: brain.byPath['wiki/event']! };
  const placeOf = new Map(refs.flatMap((ref, n) => {
    const pageId = askedPageId(userId, ref);
    return pageId ? [[pageFileName(pageId), n] as const] : [];
  }));
  const items = await db.collectionItem.findMany({
    where: {
      collectionId: { in: [folders.thing, folders.event] },
      name: { in: [...placeOf.keys()] },
      isLatest: true,
      deletedAt: null,
    },
    select: { name: true, collectionId: true, versionNumber: true },
  });
  return items.map((i) => ({
    n: placeOf.get(i.name)!,
    type: i.collectionId === folders.event ? 'event' : 'thing',
    version: i.versionNumber,
  }));
}

/**
 * The build's check step (brain-ingest-review-guide.md Q6): how the brain's pages point at each
 * other (links, footnote sources, affects / causedBy / supersedes, partOf), from brain_pages, so no
 * page is opened.
 */
export async function checkBrainPages(
  userId: string,
  workspaceId: string,
  /** `brainRefs`: digests or ids. */
  onlyPages?: string[],
): Promise<{ problems: { page: string; problems: string[] }[]; names: { page: string; slug: UnreadableString | null }[] }> {
  await keepBuildAlive(userId);
  await noteActivity(userId, workspaceId, 'checking links');
  const brain = await ensureBrainCollection(userId, workspaceId);

  // A Brain can hold lakhs of pages: they are read a batch at a time, each with only what it points at.
  const mine = { ownerUserId: userId, workspaceId };
  const sourceFolders = sourceFoldersIn(brain);
  const only = onlyPages?.flatMap((ref) => askedPageId(userId, ref) ?? []);
  const problems: PageGraphProblems[] = [];
  let checked = 0;
  let after = '';
  for (;;) {
    // 1. The next pages to check. Tasks share brain_pages but don't link to anything.
    const batch: GraphRow[] = await db.brainPage.findMany({
      where: { ...mine, type: { in: ['thing', 'event'] }, pageId: { gt: after, ...(only ? { in: only } : {}) } },
      select: GRAPH_FIELDS,
      orderBy: { pageId: 'asc' },
      take: CHECK_BATCH,
    });
    if (batch.length === 0) break;
    after = batch[batch.length - 1]!.pageId;
    checked += batch.length;

    // 2. The pages they point at, and those above them (a partOf loop), and the sources they cite.
    const pages = new Map(batch.map((row) => [row.pageId, row]));
    let wanted = batch.flatMap((row) => [...row.links, ...row.affects, ...row.causedBy, ...row.supersedes, ...(row.partOf ? [row.partOf] : [])]);
    while ((wanted = [...new Set(wanted)].filter((id) => !pages.has(id))).length > 0) {
      const found: GraphRow[] = await db.brainPage.findMany({ where: { ...mine, type: { in: ['thing', 'event'] }, pageId: { in: wanted } }, select: GRAPH_FIELDS });
      if (found.length === 0) break;
      for (const row of found) pages.set(row.pageId, row);
      wanted = found.flatMap((row) => (row.partOf ? [row.partOf] : []));
    }
    const sources = await findSources(brain.root.id, sourceFolders, batch.flatMap((row) => row.sourceIds));

    // 3. Check.
    problems.push(...checkPageGraph([...pages.values()].map(({ pageId, ...row }) => ({ ...row, slug: pageId })), new Set(sources.keys()), batch.map((row) => row.pageId)));
    if (batch.length < CHECK_BATCH) break;
  }

  logger.info('[brain] pages checked', { userId, pages: checked, withProblems: problems.length });

  // The names of the pages the problems are about or mention, for the agent.
  const named = problems.flatMap((page) => [page.slug, ...page.problems.flatMap((problem) => problem.match(/p_[0-9a-f]{20}/g) ?? [])]);
  const rows = named.length > 0 ? await db.brainPage.findMany({ where: { ...mine, pageId: { in: [...new Set(named)] } }, select: { pageId: true, pageSlug: true } }) : [];
  return {
    problems: problems.map((page) => ({ page: page.slug, problems: page.problems })),
    names: rows.map((row) => ({ page: row.pageId, slug: row.pageSlug })),
  };
}

/** What the link check reads of a page. */
const GRAPH_FIELDS = { pageId: true, type: true, partOf: true, affects: true, causedBy: true, supersedes: true, links: true, sourceIds: true } as const;
type GraphRow = { pageId: string; type: string; partOf: string | null; affects: string[]; causedBy: string[]; supersedes: string[]; links: string[]; sourceIds: string[] };
const CHECK_BATCH = 500;
