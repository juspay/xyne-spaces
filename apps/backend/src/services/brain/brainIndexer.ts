/**
 * Indexes the files of a person's Brain collection into the brain's search schemas (brain-ingest-flow.md,
 * step F). The Vespa file worker hands every Knowledge Base job whose file sits in a Brain here instead of
 * mapping it to the `file` schema:
 *
 *   sources/…  → brain_source (chunks) + brain_folder; an upload also lands in the person's inbox
 *   wiki/…     → brain_page (+ the page index row) and the generated sections of the pages it touches
 *
 * Documents are whole-document puts through the encryption gateway (vespa-gateway), keyed
 * `<ownerId>~<id>`, with exactly the fields the prod schemas have (vespa-app-schemas-v3).
 */
import { createHash, randomUUID } from 'node:crypto';
import { AttachmentEntityType } from '@xyne/shared';
import {
  chunkSource,
  deriveTargets,
  embedText,
  generatedFor,
  normalizeName,
  pageDocId,
  parsePage,
  parseTask,
  sourceIdOf,
  sourceIdentifiers,
  TASKS_FOLDER,
  titleFor,
  toText,
  vespaDocId,
  withGenerated,
  type BrainOwner,
  type Page,
  type Task,
} from '@xyne/brain-core';
import { db } from '@/database/client';
import { getStorageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';
import vespa, { VESPA_NAMESPACE } from '@/vespa/client';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { brainLocationOf, type BrainLocation } from './brainCollection';
import { addInboxItem, removeFileFromInbox } from './brainInbox';
// Registers the brain card's inbox listener in every process that changes the inbox.
import './brainCard';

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

const put = (schema: string, ctx: BrainCtx, id: string, fields: Record<string, unknown>) =>
  vespa.vespaClient.putDocument(schema, vespaDocId(ctx.ownerId, id), fields, {
    namespace: VESPA_NAMESPACE,
    workspaceId: ctx.workspaceId,
  });

const remove = (schema: string, ownerId: string, id: string) =>
  vespa.vespaClient.removeDocument(schema, vespaDocId(ownerId, id), { namespace: VESPA_NAMESPACE });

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

/** Where a Knowledge Base file job's file sits in a brain, or null when it isn't a brain file. */
export async function brainFileForJob(docId: string): Promise<{ item: Item; loc: BrainLocation } | null> {
  const item = await itemForJob(docId);
  if (!item) return null;
  const loc = await brainLocationOf(item);
  return loc ? { item, loc } : null;
}

async function contextFor(loc: BrainLocation): Promise<BrainCtx> {
  const ws = await db.workspace.findUnique({ where: { id: loc.root.workspaceId }, select: { orgId: true } });
  return { ownerId: loc.root.ownerId, workspaceId: loc.root.workspaceId, orgId: ws?.orgId ?? '', loc };
}

/** The text of one version of a brain file, opened for the search index (readFileForIndex). */
async function readItemText(item: Pick<Item, 'id' | 'name'>, workspaceId: string): Promise<string> {
  const attachment = await db.messageAttachment.findFirst({
    where: { entityId: item.id, entityType: AttachmentEntityType.COLLECTION },
    select: { url: true },
  });
  if (!attachment?.url) throw new Error(`brain: no stored file for item ${item.id}`);
  const storage = getStorageService();
  const key = attachment.url.trim();
  // Sealed files are opened through the encryption service, for indexing only.
  const buffer =
    storage instanceof SafeStorageService
      ? await storage.readFileForIndex(key, workspaceId)
      : await storage.getFileBuffer(key);
  const converted = toText(item.name, buffer);
  if (!converted) throw new Error(`brain: "${item.name}" is not a text or Markdown file`);
  return converted.text;
}

/** The Brain's folders (collection rows under the root), by id. */
async function brainFolders(rootId: string) {
  const rows = await db.collection.findMany({
    where: { rootCollectionId: rootId, parentId: { not: null }, deletedAt: null },
    select: { id: true, parentId: true, name: true, createdAt: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));

  /** The folder ids from the top of the Brain down to `id`. */
  const chain = (id: string): string[] => {
    const path: string[] = [];
    let folder = byId.get(id);
    while (folder) {
      path.unshift(folder.id);
      folder = folder.parentId ? byId.get(folder.parentId) : undefined;
    }
    return path;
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
  const text = await readItemText(item, ctx.workspaceId);
  const sourceId = sourceIdOf(item.fileId, item.versionNumber);

  const title = titleFor(text, item.name);
  const identifiers = sourceIdentifiers(text);

  const chunks = chunkSource(text, title);
  const folderIds = await feedFolderPath(ctx, item.collectionId);
  await put(SOURCE_SCHEMA, ctx, sourceId, {
    sourceId,
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    orgId: ctx.orgId,
    title,
    synopsis: '',
    identifiers,
    origin: `${ctx.loc.folderPath}/${item.name}`,
    url: '',
    mimeType: /\.(md|markdown)$/i.test(item.name) ? 'text/markdown' : 'text/plain',
    contentHash: createHash('sha256').update(text).digest('hex'),
    folderIds,
    chunks: chunks.map((c) => c.text),
    chunkSpans: chunks.map((c) => c.span),
    ingestedAt: item.createdAt.getTime(),
    occurredAt: occurredAtOf(item),
  });
  // An upload waits for the person's next build. A call's source is written by the build run itself.
  if (ctx.loc.folderPath.startsWith('sources/uploads')) {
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

/** sourceId → its folder chain, for every version of every source file in the brain. */
async function sourceFolderMap(rootId: string): Promise<Map<string, string[]>> {
  const { chain } = await brainFolders(rootId);
  const items = await db.collectionItem.findMany({
    where: { rootCollectionId: rootId, deletedAt: null },
    select: { fileId: true, versionNumber: true, collectionId: true },
  });
  const sourceFolders = await db.collection.findMany({
    where: { rootCollectionId: rootId, scopeType: 'BRAIN_SOURCES', deletedAt: null },
    select: { id: true },
  });
  const sourceFolderIds = new Set(sourceFolders.map((folder) => folder.id));
  const out = new Map<string, string[]>();
  for (const it of items) {
    if (!sourceFolderIds.has(it.collectionId)) continue;
    out.set(sourceIdOf(it.fileId, it.versionNumber), chain(it.collectionId));
  }
  return out;
}

// ─── pages ────────────────────────────────────────────────────────────────

function parseItemPage(item: Pick<Item, 'name'>, folderPath: string, text: string): Page {
  const { page, errors } = parsePage(`${folderPath}/${item.name}`, text);
  if (!page) throw new Error(`brain: page ${item.name} doesn't parse: ${errors.join('; ')}`);
  // The build tools validate before writing; a page that still has problems is indexed as written.
  if (errors.length) logger.warn('[brain] indexing a page with problems', { file: item.name, errors: errors.slice(0, 5) });
  return page;
}

/** The brain_page document for a page, with `body` carrying its generated sections. */
function pageFields(
  ctx: BrainCtx,
  page: Page,
  body: string,
  sources: Map<string, string[]>,
  knownSlugs: Set<string>,
): Record<string, unknown> {
  const ref = (slug: string) => pageDocId(ctx.ownerId, slug);

  // The page's citations of sources that still exist, each source and span once.
  const citedByKey = new Map<string, Page['footnotes'][string]>();
  for (const footnote of Object.values(page.footnotes)) {
    if (sources.has(footnote.sourceId)) citedByKey.set(`${footnote.sourceId} ${footnote.span}`, footnote);
  }
  const cited = [...citedByKey.values()];

  // The page is in every folder one of its cited sources is in.
  const folderIds = [...new Set(cited.flatMap((footnote) => sources.get(footnote.sourceId) ?? []))];

  // The names the page is found by: its title, aliases and slug, normalised.
  const nameKeys = [page.title, ...page.aliases, page.slug.replace(/-/g, ' ')].map(normalizeName).filter(Boolean);

  return {
    docId: ref(page.slug),
    slug: page.slug,
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    orgId: ctx.orgId,
    title: page.title,
    aliases: page.aliases,
    nameKeys: [...new Set(nameKeys)],
    folderIds,
    pageType: page.type,
    kind: page.kind,
    identifiers: [...new Set(page.identifiers.map((i) => i.toLowerCase()))],
    affects: page.affects.map(ref),
    // People are plain names until their page exists.
    // Plain names are stored lower-cased and trimmed, the way search's participant filter asks for them.
    participants: page.participants.map((p) => (knownSlugs.has(p) ? ref(p) : nameKey(p))),
    causedBy: page.causedBy.map(ref),
    supersedes: page.supersedes.map(ref),
    partOf: page.partOf ? ref(page.partOf) : '',
    state: page.state,
    date: dayMs(page.date),
    oneLiner: page.oneLiner,
    body,
    embedText: embedText(page),
    links: Object.fromEntries(Object.entries(page.links).map(([n, slug]) => [n, ref(slug)])),
    // A citation of a source that's gone stays in the text but points at nothing (decided 2026-12-16).
    sources: cited.map((f) => ({ sourceId: f.sourceId, span: f.span })),
    status: page.status,
    path: page.path,
    contentHash: page.contentHash,
    updatedAt: dayMs(page.updatedAt) || Date.now(),
    // The newest footnote date: "newest" for thing pages follows when things happened, not when they were written.
    lastSourceAt: Math.max(0, ...Object.values(page.footnotes).map((footnote) => dayMs(footnote.date))),
  };
}

/** Read and parse a page file by its KB fileId (latest version). */
async function loadPage(fileId: string): Promise<Page | null> {
  const item = await db.collectionItem.findFirst({
    where: { fileId, isLatest: true, deletedAt: null },
    select: { id: true, name: true, collectionId: true, rootCollectionId: true },
  });
  if (!item) return null;
  const loc = await brainLocationOf(item);
  if (!loc || loc.area !== 'wiki') return null;
  return parsePage(`${loc.folderPath}/${item.name}`, await readItemText(item, loc.root.workspaceId)).page ?? null;
}

async function indexPage(ctx: BrainCtx, item: Item): Promise<void> {
  const page = parseItemPage(item, ctx.loc.folderPath, await readItemText(item, ctx.workspaceId));
  // A renamed page file: drop what was indexed under its old slug.
  const stale = await db.brainPage.findMany({
    where: { ownerUserId: ctx.ownerId, fileId: item.fileId, NOT: { slug: page.slug } },
    select: { slug: true },
  });
  for (const old of stale) {
    await remove(PAGE_SCHEMA, ctx.ownerId, pageDocId(ctx.ownerId, old.slug));
    await db.brainPage.delete({ where: { ownerUserId_slug: { ownerUserId: ctx.ownerId, slug: old.slug } } });
  }
  const row = {
    workspaceId: ctx.workspaceId,
    pageId: pageDocId(ctx.ownerId, page.slug),
    fileId: item.fileId,
    type: page.type,
    kind: page.kind,
    date: page.date || null,
    partOf: page.partOf || null,
    affects: page.affects,
    causedBy: page.causedBy,
    supersedes: page.supersedes,
    links: [...new Set(Object.values(page.links))],
    sourceIds: page.sourceIds,
    participants: page.participants,
  };
  await db.brainPage.upsert({
    where: { ownerUserId_slug: { ownerUserId: ctx.ownerId, slug: page.slug } },
    create: { ownerUserId: ctx.ownerId, slug: page.slug, ...row },
    update: row,
  });
  await deriveAround(ctx, page);
}

type PageRow = Awaited<ReturnType<typeof db.brainPage.findMany>>[number];

/**
 * Re-put `page` and every page whose generated sections it can change, each with its sections
 * rebuilt. One person's pages are rebuilt one change at a time (a Redis lock), and always from the
 * current pages, so the last change wins.
 */
async function deriveAround(ctx: BrainCtx, page: Page | null, extraTargets: string[] = []): Promise<void> {
  await withDeriveLock(ctx.ownerId, async () => {
    const allRows = await db.brainPage.findMany({ where: { ownerUserId: ctx.ownerId } });
    // Tasks share brain_pages with the pages, but have no generated sections and aren't pages.
    const rows = allRows.filter((row) => row.type !== 'task');
    const taskRows = allRows.filter((row) => row.type === 'task');

    // 1. The pages whose generated sections this change can alter.
    const targets = pagesToRebuild(page, rows, extraTargets);

    // 2. The pages those sections are computed from.
    const inputs = pagesToRead(targets, rows);

    // 3. Read them (the changed page is already in hand), and the tasks of the targets.
    const pages = await loadPages(page, inputs, rows);
    const tasks = await loadTasksFor(targets, taskRows);

    // 4. Rebuild each target's generated sections and put it in the search index.
    //    Person pages list their meetings with the brain's owner, so the owner's name is needed.
    const sources = await sourceFolderMap(ctx.loc.root.id);
    const knownSlugs = new Set(rows.map((row) => row.slug));
    const deriveContext = { owner: await brainOwnerOf(ctx.ownerId), tasks };
    for (const slug of targets) {
      const target = pages.get(slug);
      if (!target) continue;
      const body = withGenerated(target.body, generatedFor(target, pages, undefined, deriveContext));
      await put(PAGE_SCHEMA, ctx, pageDocId(ctx.ownerId, target.slug), pageFields(ctx, target, body, sources, knownSlugs));
    }
  });
}

/** How long to wait for another change of the same brain to finish, and how often to look. */
const DERIVE_LOCK_SECONDS = 120;
const DERIVE_LOCK_WAIT_MS = 120_000;
const DERIVE_LOCK_POLL_MS = 500;

/**
 * Run `work` while holding the person's derive lock. If another change holds it for longer than
 * DERIVE_LOCK_WAIT_MS, go on without it: a rare overlap is better than dropping the update.
 */
async function withDeriveLock(ownerId: string, work: () => Promise<void>): Promise<void> {
  const lockKey = `brain:derive:${ownerId}`;
  // This holder's own value, so it releases only its own lock (not one taken after its lock lapsed).
  const token = randomUUID();
  const deadline = Date.now() + DERIVE_LOCK_WAIT_MS;

  let locked = await redisService.set(lockKey, token, DERIVE_LOCK_SECONDS, true);
  while (!locked && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, DERIVE_LOCK_POLL_MS));
    locked = await redisService.set(lockKey, token, DERIVE_LOCK_SECONDS, true);
  }

  try {
    await work();
  } finally {
    if (locked) await releaseIfHeld(lockKey, token).catch(() => undefined);
  }
}

/** Delete `key` only while it still holds `token`, in one step. */
const RELEASE_IF_HELD = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
async function releaseIfHeld(key: string, token: string): Promise<void> {
  await redisService.getClient().eval(RELEASE_IF_HELD, 1, key, token);
}

/**
 * The pages to rebuild: what the changed page points at (deriveTargets), any extra targets, and
 * the parents of all of those up the partOf chain (a project's Tracks and Logbook cover its whole
 * subtree).
 */
function pagesToRebuild(page: Page | null, rows: PageRow[], extraTargets: string[]): Set<string> {
  const partOfBySlug = new Map(rows.map((row) => [row.slug, row.partOf]));
  const changed = page ? deriveTargets(page, new Map([[page.slug, page]])) : [];
  const targets = new Set([...changed, ...extraTargets]);

  for (const target of [...targets]) {
    let parent = partOfBySlug.get(target);
    while (parent && !targets.has(parent)) {
      targets.add(parent);
      parent = partOfBySlug.get(parent);
    }
  }
  return targets;
}

/**
 * The pages the targets' generated sections are computed from: the targets, everything under them
 * (their partOf subtrees), and every event that affects, is caused by or supersedes any of those.
 */
function pagesToRead(targets: Set<string>, rows: PageRow[]): Set<string> {
  const needed = new Set(targets);

  // Everything under the targets, following partOf down.
  const toVisit = [...targets];
  while (toVisit.length > 0) {
    const parent = toVisit.pop()!;
    for (const row of rows) {
      if (row.partOf === parent && !needed.has(row.slug)) {
        needed.add(row.slug);
        toVisit.push(row.slug);
      }
    }
  }

  // The events that point at any of them, or that a target person took part in.
  for (const row of rows) {
    if (row.type !== 'event') continue;
    const pointsAt = [...row.affects, ...row.causedBy, ...row.supersedes];
    const withTargetPerson = (row.participants ?? []).some((participant) => targets.has(slugForParticipant(participant)));
    if (pointsAt.some((slug) => needed.has(slug)) || withTargetPerson) needed.add(row.slug);
  }
  return needed;
}

/** A person's name as the search index stores it (hashed by the gateway): lower-cased and trimmed. */
function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** A participant as a slug: it is one already, or it is a plain name ("Nikunj Gupta" → "nikunj-gupta"). */
function slugForParticipant(participant: string): string {
  return normalizeName(participant).replace(/ /g, '-');
}

/** The brain's owner, by name, for the "Meetings with <owner>" sections; undefined if unknown. */
async function brainOwnerOf(ownerUserId: string): Promise<BrainOwner | undefined> {
  const user = await db.user.findUnique({ where: { id: ownerUserId }, select: { name: true } }).catch(() => null);
  // A name stored sealed can't be used here; the section is then left out.
  const name = typeof user?.name === 'string' ? user.name.trim() : '';
  return name ? { name, aliases: [] } : undefined;
}

/** Read the `slugs` pages from their files; `page` (the one that changed) is used as it is. */
async function loadPages(page: Page | null, slugs: Set<string>, rows: PageRow[]): Promise<Map<string, Page>> {
  const fileIdBySlug = new Map(rows.map((row) => [row.slug, row.fileId]));
  const pages = new Map<string, Page>(page ? [[page.slug, page]] : []);

  for (const slug of slugs) {
    if (pages.has(slug)) continue;
    const fileId = fileIdBySlug.get(slug);
    if (!fileId) continue;
    const loaded = await loadPage(fileId).catch(() => null);
    if (loaded) pages.set(slug, loaded);
  }
  return pages;
}

/**
 * The tasks the targets' tables need: tasks of a target track or thing, and tasks where a target
 * person is the owner or the one it is for. Read from their files.
 */
async function loadTasksFor(targets: Set<string>, taskRows: PageRow[]): Promise<Task[]> {
  const tasks: Task[] = [];
  for (const row of taskRows) {
    const ofTarget = row.partOf !== null && targets.has(row.partOf);
    const withTargetPerson = (row.participants ?? []).some((name) => targets.has(slugForParticipant(name)));
    if (!ofTarget && !withTargetPerson) continue;

    const item = await db.collectionItem.findFirst({
      where: { fileId: row.fileId, isLatest: true, deletedAt: null },
      select: { id: true, name: true, collectionId: true, rootCollectionId: true },
    });
    if (!item) continue;
    const loc = await brainLocationOf(item);
    if (!loc) continue;
    const task = await readItemText(item, loc.root.workspaceId)
      .then(parseTask)
      .catch(() => null);
    if (task) tasks.push(task);
  }
  return tasks;
}

// ─── tasks ────────────────────────────────────────────────────────────────

/**
 * A task file was written: its brain_pages row (so derive and the check step know it), its
 * brain_page document (pageType "task", so find-task finds it), and the tables of its track and of
 * the people on it.
 */
async function indexTask(ctx: BrainCtx, item: Item): Promise<void> {
  const text = await readItemText(item, ctx.workspaceId);
  const task = parseTask(text);
  if (!task.taskId) throw new Error(`brain: task file ${item.name} has no taskId`);

  const people = [task.owner, task.for].filter(Boolean);
  const sourceIds = [...new Set(task.history.map((entry) => entry.sourceId))];
  const created = task.history[0]?.date ?? task.updatedAt;

  const row = {
    workspaceId: ctx.workspaceId,
    pageId: pageDocId(ctx.ownerId, task.taskId),
    fileId: item.fileId,
    type: 'task',
    kind: 'task',
    date: created || null,
    partOf: task.track || null,
    affects: [],
    causedBy: [],
    supersedes: [],
    links: [],
    sourceIds,
    participants: people,
  };
  await db.brainPage.upsert({
    where: { ownerUserId_slug: { ownerUserId: ctx.ownerId, slug: task.taskId } },
    create: { ownerUserId: ctx.ownerId, slug: task.taskId, ...row },
    update: row,
  });

  const ref = (slug: string) => pageDocId(ctx.ownerId, slug);
  await put(PAGE_SCHEMA, ctx, ref(task.taskId), {
    docId: ref(task.taskId),
    slug: task.taskId,
    ownerId: ctx.ownerId,
    workspaceId: ctx.workspaceId,
    orgId: ctx.orgId,
    pageType: 'task',
    kind: 'task',
    title: task.task,
    oneLiner: task.task,
    // The whole file: find-task gives the agent the task exactly as stored, to change it.
    body: text,
    embedText: task.task,
    state: task.state,
    partOf: task.track ? ref(task.track) : '',
    owner: nameKey(task.owner),
    for: nameKey(task.for),
    participants: people.map(nameKey),
    due: dayMs(task.due),
    identifiers: task.ticket ? [task.ticket.toLowerCase()] : [],
    sources: sourceIds.map((sourceId) => ({ sourceId, span: '' })),
    date: dayMs(created),
    updatedAt: dayMs(task.updatedAt) || Date.now(),
    lastSourceAt: dayMs(task.updatedAt),
    path: `${TASKS_FOLDER}/${item.name}`,
    contentHash: createHash('sha256').update(text).digest('hex'),
  });

  await deriveAround(ctx, null, [...(task.track ? [task.track] : []), ...people.map(slugForParticipant)]);
}

/** A task file was deleted: its document and row go, and its track and people lose it from their tables. */
async function deleteTask(ctx: BrainCtx, item: Item): Promise<void> {
  const row = await db.brainPage.findFirst({ where: { ownerUserId: ctx.ownerId, fileId: item.fileId } });
  if (!row) return;
  await remove(PAGE_SCHEMA, ctx.ownerId, row.pageId);
  await db.brainPage.delete({ where: { id: row.id } });
  const targets = [...(row.partOf ? [row.partOf] : []), ...(row.participants ?? []).map(slugForParticipant)];
  await deriveAround(ctx, null, targets);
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
    await remove(SOURCE_SCHEMA, ctx.ownerId, sourceId);
  }
  await removeFileFromInbox(ctx.ownerId, sourceIds);

  // Pages that cited it keep their text and lose the citation (decided 2026-12-16): re-put them.
  const citing = await db.brainPage.findMany({
    where: { ownerUserId: ctx.ownerId, sourceIds: { hasSome: sourceIds } },
    select: { fileId: true },
  });
  for (const row of citing) {
    const page = await loadPage(row.fileId).catch(() => null);
    if (page) await deriveAround(ctx, page);
  }
}

/** A page file was deleted: it leaves the index, and the pages it pointed at drop it from their generated sections. */
async function deletePage(ctx: BrainCtx, item: Item): Promise<void> {
  const row = await db.brainPage.findFirst({ where: { ownerUserId: ctx.ownerId, fileId: item.fileId } });
  if (!row) return;
  await remove(PAGE_SCHEMA, ctx.ownerId, row.pageId);
  await db.brainPage.delete({ where: { id: row.id } });

  const pointedAt = [...row.affects, ...row.causedBy, ...row.supersedes];
  if (row.partOf) pointedAt.push(row.partOf);
  for (const slug of pointedAt) {
    const target = await db.brainPage.findUnique({
      where: { ownerUserId_slug: { ownerUserId: ctx.ownerId, slug } },
      select: { fileId: true },
    });
    const page = target ? await loadPage(target.fileId).catch(() => null) : null;
    if (page) await deriveAround(ctx, page);
  }
}

/**
 * The quick name-only job for a brain page (queued ahead of the full job, at top priority).
 *
 * It records that the page exists, from its file name alone, so the rest of a build sees it within
 * seconds instead of after the full job (brain-ingest-review-guide.md Q4). It reads nothing: the
 * file name is the page's slug and the folder is its type. The full job fills in the rest of the
 * same row later, and this never overwrites what the full job already wrote.
 */
export async function recordBrainPageName(found: { item: Item; loc: BrainLocation }): Promise<void> {
  const { item, loc } = found;

  // Only wiki pages are listed in brain_pages; sources and deleted files need nothing here.
  if (loc.area !== 'wiki' || item.deletedAt) return;

  const ctx = await contextFor(loc);
  const slug = item.name.replace(/\.md$/i, '');
  const type = loc.folderPath === 'wiki/event' ? 'event' : 'thing';

  await db.brainPage.upsert({
    where: { ownerUserId_slug: { ownerUserId: ctx.ownerId, slug } },
    create: {
      workspaceId: ctx.workspaceId,
      ownerUserId: ctx.ownerId,
      slug,
      pageId: pageDocId(ctx.ownerId, slug),
      fileId: item.fileId,
      type,
      // Not known until the full job reads the page.
      kind: '',
      affects: [],
      causedBy: [],
      supersedes: [],
      links: [],
      sourceIds: [],
      participants: [],
    },
    // The row already exists (an older page, or the full job ran first): leave it as it is.
    update: {},
  });
  logger.info('[brain] page name recorded', { owner: ctx.ownerId, slug, type });
}

/** Handle a Knowledge Base file job for a file in a brain (see brainFileForJob). */
export async function handleBrainFile(found: { item: Item; loc: BrainLocation }, jobType: string): Promise<void> {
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
