/**
 * Indexes the files of a person's Brain collection into the brain's search schemas (brain-ingest-flow.md,
 * step F). The Vespa file worker hands every Knowledge Base job whose file sits in a Brain here instead of
 * mapping it to the `file` schema:
 *
 *   sources/…  → brain_source (chunks) + brain_folder; an upload also lands in the person's inbox
 *   wiki/…     → brain_page (+ the page index row)
 *   tasks/…    → brain_page (pageType task) + its index row
 *
 * The backend never reads a Brain file (review R-3): the stored ciphertext goes to the encryption
 * service, which opens it and has the transformer parse it (its brainExtract); the
 * structure comes back plain, the written text (title, one-liner, body, chunks) encrypted. Without
 * client encryption the same parse runs here.
 *
 * Generated sections (Tracks, Logbook, Timeline …) are not indexed: they are built from the brain_pages
 * rows when a page is opened (brainGenerated.ts), so one file job writes one page.
 *
 * Documents are written under `<ownerId>~<id>` through the encryption gateway (and the orchestrator
 * when indexing runs in its own network): writeBrainDocument.
 */
import { AttachmentEntityType, hasFileContainerMagic } from '@xyne/shared';
import {
  brainExtract,
  rowFieldsOf,
  sourceIdOf,
  TASKS_FOLDER,
  toText,
  vespaDocId,
  type BrainExtractProfile,
  type BrainPagePlain,
  type BrainSourcePlain,
  type BrainTaskPlain,
} from '@xyne/brain-core';
import { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { getStorageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { config } from '@/config/env';
import { indexesBehindEncryption } from '@/services/encryption/transformForRecipient';
import { writeBrainDocument } from '@/services/indexing/orchestratorClient';
import { VESPA_NAMESPACE } from '@/vespa/client';
import { textForIndex } from '@/vespa/indexText';
import { SubApp } from '@/vespa/src/types';
import { vespaQueue } from '@/queues/vespaQueue';
import { logger } from '@/utils/logger';
import { brainLocationOf, type BrainLocation } from './brainCollection';
import { sealedExtract } from './brainExtractGuard';
import { addInboxItem, removeFileFromInbox } from './brainInbox';
import { pageFileName, pageIdOf } from './brainPageIds';
import { savePageRow, saveTaskRow } from './brainPageRow';
import { findSources } from './brainSourceLookup';

const PAGE_SCHEMA = 'brain_page';
const SOURCE_SCHEMA = 'brain_source';
const FOLDER_SCHEMA = 'brain_folder';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = (d: string): number => (DATE_RE.test(d) ? Date.parse(`${d}T00:00:00Z`) : 0);

/** The Knowledge Base item fields the indexer works with. */
const ITEM_FIELDS = {
  id: true,
  fileId: true,
  name: true,
  versionNumber: true,
  rootCollectionId: true,
  collectionId: true,
  deletedAt: true,
  createdAt: true,
} as const;

type Item = {
  id: string;
  fileId: string;
  name: string;
  versionNumber: number;
  rootCollectionId: string;
  collectionId: string;
  deletedAt: Date | null;
  createdAt: Date;
};

interface BrainCtx {
  ownerId: string;
  workspaceId: string;
  orgId: string;
  loc: BrainLocation;
}

// ─── reading a Brain file (behind encryption) ─────────────────────────────

/** Written text as the indexer holds it: sealed, a string or a list. */
type SealedValue = UnreadableString | UnreadableString[];

interface Extracted<P> {
  /** A source's text chunks, sealed. */
  chunks: UnreadableString[];
  plain: P;
  sealed: Record<string, SealedValue | undefined>;
}

const box = (value: string): UnreadableString => UnreadableString.make(value);

function boxAll(sealed: Record<string, string | string[] | null>): Record<string, SealedValue | undefined> {
  const out: Record<string, SealedValue | undefined> = {};
  for (const [key, value] of Object.entries(sealed)) {
    if (typeof value === 'string') out[key] = box(value);
    else if (Array.isArray(value)) out[key] = value.map(box);
  }
  return out;
}

/** A sealed value for a search document field: the gateway opens it (textForIndex, then sealForVespaGateway). */
function forIndex(value: SealedValue | undefined): string | string[] {
  if (value === undefined) return '';
  return Array.isArray(value) ? value.map((v) => textForIndex(v)) : textForIndex(value);
}

/** One sealed string (not a list), or null. */
function single(value: SealedValue | undefined): UnreadableString | null {
  return value instanceof UnreadableString ? value : null;
}

const mimeTypeOf = (name: string): string => (/\.(md|markdown)$/i.test(name) ? 'text/markdown' : 'text/plain');

/** Where a Brain file version is stored (its attachment's storage key). */
async function storedKeyOf(item: Pick<Item, 'id'>): Promise<string> {
  const attachment = await db.messageAttachment.findFirst({
    where: { entityId: item.id, entityType: AttachmentEntityType.COLLECTION },
    select: { url: true },
  });
  if (!attachment?.url) throw new Error(`brain: no stored file for item ${item.id}`);
  return attachment.url.trim();
}

/**
 * A Brain file's index data for `profile`. A sealed file (a storage container), or any file while
 * search documents are built behind encryption: its bytes as stored go to the encryption service's
 * file extract, which opens them, has the transformer run brainExtract and returns the written text
 * encrypted, so this process never holds it (prod's ingestion worker has no storage decryption: it
 * reads containers as stored). Otherwise (no encryption at all) the file is parsed here, as other
 * files are extracted here then.
 */
export async function extractItem<P>(item: Pick<Item, 'id' | 'name'>, workspaceId: string, profile: BrainExtractProfile): Promise<Extracted<P>> {
  const key = await storedKeyOf(item);
  const storage = getStorageService();
  const bytes = storage instanceof SafeStorageService ? await storage.getStoredBuffer(key) : await storage.getFileBuffer(key);
  if (hasFileContainerMagic(bytes) || indexesBehindEncryption()) {
    const answer = await getEncryptionProvider().extractFile({ workspaceId, bytes, fileName: item.name, mimeType: mimeTypeOf(item.name), profile });
    const { chunks, plain, sealed } = sealedExtract(answer, item.id, profile);
    return { chunks: chunks.map(box), plain: plain as P, sealed: boxAll(sealed) };
  }
  // With encryption on, a file that isn't sealed is a fault upstream: its text isn't read or indexed here.
  if (config.enc.enableDbEncryption) {
    throw new Error(`brain: the stored file of item ${item.id} is not encrypted; not indexed`);
  }
  const converted = toText(item.name, bytes);
  if (!converted) throw new Error(`brain: "${item.name}" is not a text or Markdown file`);
  const extracted = brainExtract(profile, item.name, converted.text);
  return {
    chunks: extracted.chunks.map(box),
    plain: extracted.brain.plain as P,
    sealed: boxAll(extracted.brain.sealed),
  };
}

// ─── writing documents ────────────────────────────────────────────────────

const writeOptions = (workspaceId: string) => ({ namespace: VESPA_NAMESPACE, workspaceId });

const put = (schema: string, ctx: BrainCtx, id: string, fields: Record<string, unknown>) =>
  writeBrainDocument(schema, vespaDocId(ctx.ownerId, id), { op: 'put', fields }, writeOptions(ctx.workspaceId));

const remove = (schema: string, ctx: BrainCtx, id: string) =>
  writeBrainDocument(schema, vespaDocId(ctx.ownerId, id), { op: 'delete', ownerId: ctx.ownerId }, writeOptions(ctx.workspaceId));

// ─── folders ──────────────────────────────────────────────────────────────

/** The Brain's folders (collection rows under the root), by id. */
async function brainFolders(rootId: string) {
  const rows = await db.collection.findMany({
    where: { rootCollectionId: rootId, parentId: { not: null }, deletedAt: null },
    select: { id: true, parentId: true, name: true, createdAt: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));

  /** The folder ids from the top of the Brain down to `id`; none when it, or a folder above it, was deleted. */
  const chain = (id: string): string[] => {
    const path: string[] = [];
    let folder = byId.get(id);
    while (folder) {
      path.unshift(folder.id);
      if (folder.parentId === rootId) return path;
      folder = byId.get(folder.parentId!);
    }
    return [];
  };
  return { byId, chain };
}

/** Feed the brain_folder docs on a folder's path (the folder and its parents, root excluded). */
async function feedFolderPath(ctx: BrainCtx, folderId: string): Promise<string[]> {
  const { byId, chain } = await brainFolders(ctx.loc.root.id);
  const ids = chain(folderId);
  const names: string[] = [];
  for (const [i, id] of ids.entries()) {
    const folder = byId.get(id)!;
    const ancestors = ids.slice(0, i);
    names.push(folder.name);
    await put(FOLDER_SCHEMA, ctx, id, {
      docId: id,
      ownerId: ctx.ownerId,
      workspaceId: ctx.workspaceId,
      orgId: ctx.orgId,
      name: folder.name,
      // "sources/uploads/notes": the names from the top of the Brain down to this folder.
      path: names.join('/'),
      kind: 'folder',
      parentId: ancestors.at(-1) ?? '',
      ancestorIds: ancestors,
      createdAt: folder.createdAt.getTime(),
    });
  }
  return ids;
}

// ─── sources ──────────────────────────────────────────────────────────────

async function indexSource(ctx: BrainCtx, item: Item): Promise<void> {
  const { chunks, plain, sealed } = await extractItem<BrainSourcePlain>(item, ctx.workspaceId, 'brain-source');
  const sourceId = sourceIdOf(item.fileId, item.versionNumber);
  const folderIds = await feedFolderPath(ctx, item.collectionId);
  await put(SOURCE_SCHEMA, ctx, sourceId, {
    sourceId,
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    orgId: ctx.orgId,
    title: forIndex(sealed.title),
    synopsis: '',
    identifiers: forIndex(sealed.identifiers),
    origin: `${ctx.loc.folderPath}/${item.name}`,
    url: '',
    mimeType: mimeTypeOf(item.name),
    folderIds,
    chunks: chunks.map((chunk) => textForIndex(chunk)),
    chunkSpans: plain.chunkSpans,
    ingestedAt: item.createdAt.getTime(),
    occurredAt: occurredAtOf(item),
  });
  // An upload, or a note Ask AI saved from a chat, waits for the person's next build. A call's source is
  // written by the build run itself.
  if (ctx.loc.folderPath.startsWith('sources/uploads') || ctx.loc.folderPath === 'sources/chats') {
    await addInboxItem({
      workspaceId: ctx.workspaceId,
      ownerUserId: ctx.ownerId,
      kind: 'file',
      fileId: item.fileId,
      versionNumber: item.versionNumber,
      sourceId,
    });
  }
}

/**
 * When a source happened (epoch ms, UTC midnight): a call's file name starts with its date
 * ("2026-11-27 <title>.md"); anything else counts from when it was added.
 */
function occurredAtOf(item: Item): number {
  const dated = /^(\d{4}-\d{2}-\d{2}) /.exec(item.name);
  if (dated) return dayMs(dated[1]!);
  return dayMs(item.createdAt.toISOString().slice(0, 10));
}

/**
 * The source ids a row of `item` may hold: those in `sources` (files of this Brain now), and those its row has already, whose
 * file was deleted since. An id is stored readable and is any 12 digits, so one made up in a file must not get there.
 */
async function knownSourceIds(ctx: BrainCtx, item: Item, sources: Map<string, string[]>): Promise<Set<string>> {
  const row = await db.brainPage.findFirst({ where: { ownerUserId: ctx.ownerId, fileId: item.fileId }, select: { sourceIds: true } });
  return new Set([...sources.keys(), ...(row?.sourceIds ?? [])]);
}

/** sourceId → its folder chain, for those of `sourceIds` that are files of the brain. */
async function sourceFoldersOf(rootId: string, sourceIds: Iterable<string>): Promise<Map<string, string[]>> {
  const [{ chain }, folders] = await Promise.all([
    brainFolders(rootId),
    db.collection.findMany({ where: { rootCollectionId: rootId, scopeType: 'BRAIN_SOURCES', deletedAt: null }, select: { id: true } }),
  ]);
  const found = await findSources(rootId, folders.map((folder) => folder.id), sourceIds);
  return new Map([...found].map(([sourceId, folderId]) => [sourceId, chain(folderId)]));
}

// ─── pages ────────────────────────────────────────────────────────────────

/** The brain_page document for a page: the agent's prose in `body`; the generated sections are built when it is opened (brainGenerated.ts). */
function pageFields(
  ctx: BrainCtx,
  plain: BrainPagePlain,
  sealed: Record<string, SealedValue | undefined>,
  sources: Map<string, string[]>,
): Record<string, unknown> {
  const ref = (digest: string) => pageIdOf(ctx.ownerId, digest);
  const docId = ref(plain.digest);

  // The page's citations of sources that still exist, each source once.
  const citedByKey = new Map<string, BrainPagePlain['footnotes'][number]>();
  for (const footnote of plain.footnotes) {
    if (sources.has(footnote.sourceId)) citedByKey.set(footnote.sourceId, footnote);
  }
  const cited = [...citedByKey.values()];

  // The page is in every folder one of its cited sources is in.
  const folderIds = [...new Set(cited.flatMap((footnote) => sources.get(footnote.sourceId) ?? []))];

  return {
    docId,
    // A page is found by its id: its name is only in `nameKeys` and `title`, which the gateway encrypts.
    slug: docId,
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    orgId: ctx.orgId,
    title: forIndex(sealed.title),
    aliases: forIndex(sealed.aliases),
    nameKeys: forIndex(sealed.nameKeys),
    folderIds,
    pageType: plain.type,
    kind: plain.kind,
    identifiers: forIndex(sealed.identifiers),
    affects: plain.affects.map(ref),
    // Sealed, lower-cased and trimmed, the way search's participant filter asks for them (the gateway hashes them).
    participants: plain.type === 'event' ? forIndex(sealed.people) : [],
    causedBy: plain.causedBy.map(ref),
    supersedes: plain.supersedes.map(ref),
    partOf: plain.partOf ? ref(plain.partOf) : '',
    state: plain.state,
    date: dayMs(plain.date),
    oneLiner: forIndex(sealed.oneLiner),
    body: forIndex(sealed.body),
    embedText: forIndex(sealed.embedText),
    links: Object.fromEntries(Object.entries(plain.links).map(([n, digest]) => [n, ref(digest)])),
    // A citation of a source that's gone stays in the text but points at nothing (decided 2026-12-16).
    sources: cited.map((f) => ({ sourceId: f.sourceId, span: '' })),
    status: plain.status,
    path: `${plain.type}/${pageFileName(docId)}`,
    updatedAt: dayMs(plain.updatedAt) || Date.now(),
    // The newest footnote date: "newest" for thing pages follows when things happened, not when they were written.
    lastSourceAt: Math.max(0, ...plain.footnotes.map((footnote) => dayMs(footnote.date))),
  };
}

async function indexPage(ctx: BrainCtx, item: Item): Promise<void> {
  const profile: BrainExtractProfile = ctx.loc.folderPath === 'wiki/event' ? 'brain-event' : 'brain-thing';
  const { plain, sealed } = await extractItem<BrainPagePlain>(item, ctx.workspaceId, profile);
  if (!(await isStillLatest(item))) return;
  if (plain.problems) logger.warn('[brain] indexing a page with problems', { file: item.name, problems: plain.problems });

  // The file names another page now: drop what was indexed for it before.
  const stale = await db.brainPage.findMany({ where: { ownerUserId: ctx.ownerId, fileId: item.fileId, NOT: { pageId: pageIdOf(ctx.ownerId, plain.digest) } } });
  for (const old of stale) {
    await remove(PAGE_SCHEMA, ctx, old.pageId);
    await db.brainPage.delete({ where: { id: old.id } });
  }

  // Which of the sources it cites are this Brain's: an id that is neither, nor was one when the page was saved, is dropped.
  const sources = await sourceFoldersOf(ctx.loc.root.id, plain.sourceIds);
  const known = await knownSourceIds(ctx, item, sources);

  // The write already saved this row (writePage); the file is what counts, so write it again from there.
  const { pageId } = await savePageRow({
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    fileId: item.fileId,
    fileVersion: item.versionNumber,
    digest: plain.digest,
    slug: single(sealed.slug),
    type: plain.type,
    fields: { ...rowFieldsOf(plain), sourceIds: plain.sourceIds.filter((id) => known.has(id)) },
    people: plain.people,
    owner: { digest: plain.ownerDigest, name: single(sealed.owner) },
    title: single(sealed.title),
    oneLiner: single(sealed.oneLiner),
  });

  if (!(await isStillLatest(item))) return;
  await put(PAGE_SCHEMA, ctx, pageId, pageFields(ctx, plain, sealed, sources));
}

// ─── tasks ────────────────────────────────────────────────────────────────

/**
 * A task file was written: its brain_pages row (also saved with the write, brainWrites.ts writeTask) and
 * its brain_page document (pageType "task", so find-task finds it).
 */
async function indexTask(ctx: BrainCtx, item: Item): Promise<void> {
  const { plain, sealed } = await extractItem<BrainTaskPlain>(item, ctx.workspaceId, 'brain-task');
  if (!(await isStillLatest(item))) return;
  const created = plain.firstDate || plain.updatedAt;

  // As a page's (indexPage).
  const known = await knownSourceIds(ctx, item, await sourceFoldersOf(ctx.loc.root.id, [plain.createdFrom, ...plain.sourceIds]));
  const ifKnown = (id: string): string => (known.has(id) ? id : '');
  const sourceIds = plain.sourceIds.filter((id) => known.has(id));

  const { pageId } = await saveTaskRow({
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    fileId: item.fileId,
    fileVersion: item.versionNumber,
    taskId: plain.taskId,
    fields: { ...plain, createdFrom: ifKnown(plain.createdFrom), firstSourceId: ifKnown(plain.firstSourceId), sourceIds },
    owner: { digest: plain.ownerDigest, name: single(sealed.owner) },
    for: { digest: plain.forDigest, name: single(sealed.for) },
    taskText: single(sealed.taskText),
    ticket: single(sealed.ticket),
  });

  await put(PAGE_SCHEMA, ctx, pageId, {
    docId: pageId,
    slug: plain.taskId,
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    orgId: ctx.orgId,
    pageType: 'task',
    kind: 'task',
    title: forIndex(sealed.taskText),
    oneLiner: forIndex(sealed.taskText),
    // The whole file: find-task gives the agent the task exactly as stored, to change it.
    body: forIndex(sealed.body),
    embedText: forIndex(sealed.taskText),
    state: plain.state,
    partOf: plain.track ? pageIdOf(ctx.ownerId, plain.track) : '',
    owner: forIndex(sealed.ownerName),
    for: forIndex(sealed.forName),
    participants: [sealed.ownerName, sealed.forName].flatMap((name) => (name ? forIndex(name) : [])),
    due: dayMs(plain.due),
    identifiers: forIndex(sealed.identifiers),
    sources: sourceIds.map((sourceId) => ({ sourceId, span: '' })),
    date: dayMs(created),
    updatedAt: dayMs(plain.updatedAt) || Date.now(),
    lastSourceAt: dayMs(plain.updatedAt),
    path: `${TASKS_FOLDER}/${item.name}`,
  });
}

/** A task file was deleted: its document and row go. */
async function deleteTask(ctx: BrainCtx, item: Item): Promise<void> {
  const row = await db.brainPage.findFirst({ where: { ownerUserId: ctx.ownerId, fileId: item.fileId } });
  if (!row) return;
  await remove(PAGE_SCHEMA, ctx, row.pageId);
  await db.brainPage.delete({ where: { id: row.id } });
}

// ─── deletes ──────────────────────────────────────────────────────────────

async function deleteItem(ctx: BrainCtx, item: Item): Promise<void> {
  if (ctx.loc.area === 'sources') {
    await deleteSource(ctx, item);
  } else {
    await deletePage(ctx, item);
  }
}

/** A source file was deleted: every version of it leaves the index and the inbox. */
async function deleteSource(ctx: BrainCtx, item: Item): Promise<void> {
  const versions = await db.collectionItem.findMany({ where: { fileId: item.fileId }, select: { versionNumber: true } });
  const sourceIds = versions.map((version) => sourceIdOf(item.fileId, version.versionNumber));
  for (const sourceId of sourceIds) {
    await remove(SOURCE_SCHEMA, ctx, sourceId);
  }
  await removeFileFromInbox(ctx.ownerId, sourceIds);

  // Pages that cited it keep their text and lose the citation (decided 2026-12-16): index them again
  // (their documents list only the sources that still exist).
  const citing = await db.brainPage.findMany({
    where: { ownerUserId: ctx.ownerId, sourceIds: { hasSome: sourceIds }, NOT: { type: 'task' } },
    select: { fileId: true },
  });
  for (const row of citing) {
    await vespaQueue.addJob({ schema: 'file', docId: row.fileId, jobType: 'feed', userId: ctx.ownerId, workspaceId: ctx.workspaceId, app: SubApp.COLLECTIONS });
  }
}

/** A page file was deleted: it leaves the index, and so every generated section. */
async function deletePage(ctx: BrainCtx, item: Item): Promise<void> {
  const row = await db.brainPage.findFirst({ where: { ownerUserId: ctx.ownerId, fileId: item.fileId } });
  if (!row) return;
  await remove(PAGE_SCHEMA, ctx, row.pageId);
  await db.brainPage.delete({ where: { id: row.id } });
}

/** A folder of the Brain was renamed or deleted: its documents, and those of the folders inside it, follow. */
async function handleBrainFolder(ctx: BrainCtx, folderId: string): Promise<void> {
  const { byId, chain } = await brainFolders(ctx.loc.root.id);
  if (chain(folderId).length === 0) {
    await remove(FOLDER_SCHEMA, ctx, folderId);
    return;
  }
  // Their paths start with this folder's name.
  for (const id of byId.keys()) if (chain(id).includes(folderId)) await feedFolderPath(ctx, id);
}

/** What a Knowledge Base file job is about, when it is in a Brain. */
export type BrainJob = { item: Item; loc: BrainLocation } | { folderId: string; loc: BrainLocation };

/** Handle a Knowledge Base file job for a file or folder in a brain (see brainFileForJob). */
export async function handleBrainFile(found: BrainJob, jobType: string): Promise<void> {
  if ('folderId' in found) {
    logger.info('[brain] folder job', { owner: found.loc.root.ownerId, area: found.loc.area, jobType });
    await handleBrainFolder(await contextFor(found.loc), found.folderId);
    return;
  }
  const { item, loc } = found;
  const ctx = await contextFor(loc);
  const deleted = jobType === 'delete' || !!item.deletedAt;
  logger.info('[brain] file job', { owner: ctx.ownerId, area: loc.area, folder: loc.folderPath, jobType, deleted });
  if (loc.area === 'tasks') {
    if (deleted) await deleteTask(ctx, item);
    else await indexTask(ctx, item);
    return;
  }
  if (deleted) await deleteItem(ctx, item);
  else if (loc.area === 'sources') await indexSource(ctx, item);
  else await indexPage(ctx, item);
}

/**
 * The Knowledge Base item a file job names. Feeds name the file (`fileId`); the collection delete
 * mutators name the item (`item.id`), so both are tried.
 */
async function itemForJob(docId: string): Promise<Item | null> {
  // 1. The file's latest version.
  const latest = await db.collectionItem.findFirst({ where: { fileId: docId, isLatest: true }, select: ITEM_FIELDS });
  if (latest) return latest;

  // 2. A file with no latest version (it was deleted): its newest version.
  const newest = await db.collectionItem.findFirst({
    where: { fileId: docId },
    orderBy: { versionNumber: 'desc' },
    select: ITEM_FIELDS,
  });
  if (newest) return newest;

  // 3. The job names the item itself.
  return db.collectionItem.findUnique({ where: { id: docId }, select: ITEM_FIELDS });
}

/** Where a Knowledge Base file job's file (or folder) sits in a brain, or null when it isn't in one. */
export async function brainFileForJob(docId: string): Promise<BrainJob | null> {
  const item = await itemForJob(docId);
  if (item) {
    const loc = await brainLocationOf(item);
    return loc && { item, loc };
  }
  // The mutators also queue a Brain folder that was renamed or deleted.
  const folder = await db.collection.findUnique({ where: { id: docId }, select: { id: true, rootCollectionId: true, parentId: true } });
  if (!folder?.parentId || !folder.rootCollectionId) return null;
  const loc = await brainLocationOf({ rootCollectionId: folder.rootCollectionId, collectionId: folder.id });
  return loc && { folderId: folder.id, loc };
}

/**
 * Whether `item` is still its file's current version. A job read it when it started; if the file was written
 * again meanwhile, that version has a job of its own, and this one must not put older data over it.
 */
async function isStillLatest(item: Item): Promise<boolean> {
  const now = await db.collectionItem.findUnique({ where: { id: item.id }, select: { isLatest: true, deletedAt: true } });
  const latest = !!now?.isLatest && !now.deletedAt;
  if (!latest) logger.info('[brain] file job skipped: the file has changed since it started', { fileId: item.fileId, version: item.versionNumber });
  return latest;
}

async function contextFor(loc: BrainLocation): Promise<BrainCtx> {
  const ws = await db.workspace.findUnique({ where: { id: loc.root.workspaceId }, select: { orgId: true } });
  return { ownerId: loc.root.ownerId, workspaceId: loc.root.workspaceId, orgId: ws?.orgId ?? '', loc };
}
