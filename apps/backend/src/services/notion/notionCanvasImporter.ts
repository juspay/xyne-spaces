/**
 * Notion → Canvas writer (the "ingest" half of a Notion migration).
 *
 * Input is what notionApiCollector staged from the Notion API: pages laid out like a Notion
 * "Markdown & CSV" export, plus notion-manifest.json with each page's creator. Same pipeline as the Confluence importer: markdown → convertMarkdownToBlockNote →
 * canvas row + connect group + owners → Y-Sweet doc → Vespa feed.
 *
 * Where each canvas goes is chosen on the Organise page (a channel and folder, or My Canvases) by the
 * page's Notion creator. Every canvas is private: owned by its Notion creator, mapped to a Spaces user
 * by email. A page whose creator isn't on Spaces goes to an importer with full access to it (they own
 * it until the creator joins and imports); otherwise it isn't imported. The importer joins others' pages
 * with their Notion level: full access → owner, can edit → editor, can comment → commenter, otherwise viewer.
 *
 * Re-runnable: each canvas is keyed by its Notion page id (metadata.notionImport.key), so a later
 * run updates the same canvas — never a second copy.
 */
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { Prisma } from '@prisma/client';
import { AttachmentEntityType, CanvasRole, CanvasVisibility, DocType } from '@xyne/shared';
import { sha256Hex } from '@xyne/transform';
import { derive } from '@xyne/spec';
import { readFacts } from '@/database/readFacts';
import { DatabaseClient } from '@/database/client';
import { newConnectId, resolveCanvasConnectId } from '@/database/connectGroup';
import { createCanvasWithConnectGroupTx } from '@/bypassAcl/transactions/connectGroupEntities';
import { convertMarkdownToBlockNote, getCanvasUrl } from '@/services/canvasService';
import { getStorageService } from '@/services/storage';
import { initializeYSweetDoc, syncToYSweet } from '@/utils/ysweetUtils';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { vespaQueue } from '@/queues/vespaQueue';
import { enqueueCanvasPermissionRefresh } from '@/services/canvasPermissionSync';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { config } from '@/config/env';
import { toJsonSafeValue } from '@/services/jsonSafe';
import mime from 'mime';
import { logger } from '@/utils/logger';
import { withWaitingLock } from '@/utils/waitingLock';
import { createRedisClient } from '@/services/redisFactory';
import { NOTION_MANIFEST_FILE, NOTION_REF_PREFIX, USER_MENTION_TOKEN, type NotionCollectFailure, type NotionComment, type NotionManifest, type NotionUser } from './notionApiCollector';

const NOTION_ID = /\s([0-9a-f]{32})$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

export interface NotionImportTarget {
  userId: string; // the person running the import
  workspaceId: string;
}

/**
 * Where a page goes, chosen on Organise: a channel the importer is in — at its root, in one of its
 * folders, or in a new folder — or My Canvases (channelId null). Either way access stays as in Notion
 * (its owner plus everyone who imports it); placing a page decides only where it's listed. Sharing
 * it with a channel is left to the canvas's own Share menu.
 */
export interface OAuthPlacement {
  channelId: string | null;
  folderId?: string | null; // an existing folder in that channel; absent/null = the channel's root
  newFolder?: string; // or a folder to create in that channel
}

/** One Notion page (or database) in an import — a row in Organise. */
export interface NotionPageItem {
  key: string;
  title: string;
  kind: 'page' | 'database';
  parentKey: string | null;
  depth: number;
  canPlace: boolean; // the importer owns it (created it, or has full access and its creator isn't on Spaces): they choose where it goes
  fails?: boolean; // won't be imported: its creator isn't on Spaces and the importer lacks full access
  rows?: number; // a database: how many of its rows (Notion pages) are written inside its canvas
  /** Already in Spaces: where it is now. */
  current?: { channelId: string | null; channelName?: string; folderId: string | null; folderName?: string; placedBy?: string };
}

/** What the importer may do with a page they didn't create, as far as Notion's API can tell. */
export type NotionPageAccess = 'full' | 'edit' | 'comment' | 'view';

/**
 * An import after Organise. One canvas per Notion page, private, owned by its Notion creator. The
 * importer places only pages they created; others' pages stay where they are (or, new, go to their
 * creator's Canvases), and the importer joins them with their Notion level.
 */
export interface NotionImportPlan {
  userId: string;
  /** Per page key the importer didn't create: full → owner, edit → editor, comment → commenter, view → viewer. */
  access?: Record<string, NotionPageAccess>;
  notionWorkspaceId?: string;
  /** From Organise, per page key. Pages left out keep their place (or go to My Canvases when new). */
  placements?: Record<string, OAuthPlacement>;
}

export interface SpacesUserRef {
  id: string;
  name: string;
  email: string;
  display: string; // how Spaces shows them (displayName → name → email) — comment mentions match on this
}

export interface NotionImportSummary {
  created: number;
  updated: number;
  joined: number;
  skipped: number; // existing canvases kept as they were because Notion didn't return all of the page
  folders: number;
  attachments: number;
  comments: number; // Notion comments imported as canvas comments this run
  pagesRead?: number; // everything read from Notion (pages + databases, database rows included)
  rowsInTables?: number; // of those, database rows written inside their database's canvas (not canvases of their own)
  accessRemoved: string[]; // OAuth re-import: links of the canvases this person can no longer see in Notion, so lost access to (links, not titles: titles are sealed and this summary is kept in Redis)
  warnings: string[];
  failed: Array<Omit<NotionCollectFailure, 'pageId'> & { kept?: boolean }>; // kept = existing canvas left as it was
  unresolvedUsers: Array<{ name: string; email?: string }>;
  canvases: Array<{
    title: string;
    url: string;
    status: 'created' | 'updated' | 'unchanged' | 'joined'; // unchanged = already in Spaces, Notion content the same
    moved?: boolean; // an existing canvas this import moved to a new channel or folder
    where?: string; // where it is now: "My Canvases" or "#channel › folder"
    rows?: number; // a database: its rows, written inside this canvas
    access: 'public' | 'private';
    ownerEmail?: string;
    sharedWith?: string[]; // everyone who can open this canvas in Spaces right now (its participants)
    people?: Array<{ email: string; role: string }>; // the same, with each person's role
  }>;
}

interface NotionNode {
  key: string; // Notion page id (or the relative path when an export has none)
  kind: 'page' | 'database';
  relPath: string;
  title: string;
  parentRelPath: string | null;
  canvasId?: string;
  created?: boolean;
  joinedOnly?: boolean; // a canvas already made public in Spaces — left as it is
  moved?: boolean; // an existing canvas this import moved (Organise)
  rowOf?: string; // a database row: written into its database's canvas (this relPath), not a canvas of its own
}

interface Placement {
  channelId: string | null;
  projectId: string | null;
  ownerIds: string[]; // first one is the canvas creator; then the importer, when they have full access in Notion
  editorIds: string[]; // the importer, on others' pages they can edit in Notion
  commenterIds: string[]; // the importer, on others' pages they can comment on (not edit) in Notion
  viewerIds: string[]; // the importer, on others' pages they can only view in Notion
  creatorKnown: boolean; // ownerIds[0] is the page's Notion creator; false: the importer (full access, creator not on Spaces)
  placed?: boolean; // chosen on Organise by someone allowed to place it (applies to an existing canvas too)
  folderId?: string | null; // placed in a channel: its chosen folder (null = the channel's root)
}

const db = DatabaseClient.getInstance();

/** The person running the import — still a member of this workspace. */
export async function resolveNotionImportTarget(input: { userId: string; workspaceId: string }): Promise<NotionImportTarget> {
  const user = await db.user.findFirst({ where: { id: input.userId, workspaceId: input.workspaceId }, select: { id: true } });
  if (!user) throw new Error('The importing user is not in this workspace');
  return { userId: user.id, workspaceId: input.workspaceId };
}

// ---------------------------------------------------------------------------------------------
// Staged pages: what both Organise and the import read from a collect.
// ---------------------------------------------------------------------------------------------
/** The page tree, the manifest and the owners. */
async function loadStaged(root: string, workspaceId: string) {
  const manifest = await readManifest(root);
  // With a manifest, only the pages it lists are pages: a downloaded .md/.csv attachment is a file.
  const files = manifest ? manifest.items.map(i => path.join(root, i.relPath)) : await walk(root);
  return {
    nodes: buildTree(root, files),
    owners: await resolveOwners(manifest?.users ?? [], workspaceId),
    createdBy: new Map(manifest?.items.map(i => [i.id, i.createdById]) ?? []),
    commentsByPage: new Map(manifest?.items.map(i => [i.id, i.comments ?? []]) ?? []),
    usersById: new Map(manifest?.users.map(u => [u.id, u]) ?? []),
    failures: manifest?.failures ?? [],
  };
}

/**
 * Organise rows: every page and database (rows of a database are part of its canvas), parents before
 * children, with whether the importer may place each one and where it already is in Spaces. They place
 * pages they created, and pages they have full access to whose creator isn't on Spaces (they'll own those).
 */
export async function listNotionPages(root: string, workspaceId: string, importerId: string, access: Record<string, NotionPageAccess> = {}): Promise<NotionPageItem[]> {
  const { nodes, owners, createdBy } = await loadStaged(root, workspaceId);
  const byPath = new Map(nodes.map(n => [n.relPath, n]));
  const pages: NotionPageItem[] = [];
  const depthOf = new Map<string, number>();
  for (const node of nodes) { // sorted shallow → deep, so a parent's depth is known first
    if (node.rowOf) continue;
    const parent = node.parentRelPath ? byPath.get(node.parentRelPath) : undefined;
    const depth = parent ? (depthOf.get(parent.key) ?? 0) + 1 : 0;
    depthOf.set(node.key, depth);
    const owner = owners.get(createdBy.get(node.key) ?? '');
    const current = await currentPlace(node.key, workspaceId, importerId);
    pages.push({
      key: node.key,
      title: node.title,
      kind: node.kind,
      parentKey: parent?.key ?? null,
      depth,
      // With no creator on Spaces: a canvas already imported belongs to whoever created it (they place it);
      // otherwise the importer needs full access to bring it in, or it fails.
      canPlace: owner ? owner.id === importerId : current ? (await canvasCreator(node.key, workspaceId)) === importerId : access[node.key] === 'full',
      ...(!owner && !current && access[node.key] !== 'full' ? { fails: true } : {}),
      ...(current ? { current } : {}),
      ...(node.kind === 'database' ? { rows: nodes.filter(r => r.rowOf === node.relPath).length } : {}),
    });
  }
  // Each parent followed by its own subtree.
  const kids = new Map<string | null, NotionPageItem[]>();
  for (const p of pages) kids.set(p.parentKey, [...(kids.get(p.parentKey) ?? []), p]);
  const ordered: NotionPageItem[] = [];
  const walkTree = (parent: string | null) => (kids.get(parent) ?? []).forEach(p => { ordered.push(p); walkTree(p.key); });
  walkTree(null);
  return ordered;
}

/** Who created the canvas already imported for this Notion page. */
export async function canvasCreator(key: string, workspaceId: string): Promise<string | undefined> {
  return (await db.canvas.findFirst({ where: { workspaceId, ...byNotionKey(key) }, select: { createdBy: true } }))?.createdBy;
}

/** Where an already-imported page lives now — so Organise shows it in place. */
async function currentPlace(key: string, workspaceId: string, viewerId: string): Promise<NotionPageItem['current']> {
  const canvas = await db.canvas.findFirst({
    where: { workspaceId, ...byNotionKey(key) },
    select: { channelId: true, folderId: true, createdBy: true, metadata: true },
  });
  if (!canvas) return undefined;
  const channelName = canvas.channelId
    ? (await db.channel.findFirst({ where: { id: canvas.channelId, workspaceId }, select: { name: true } }))?.name
    : undefined;
  const folderName = canvas.folderId
    ? (await db.canvasFolder.findFirst({ where: { id: canvas.folderId, workspaceId }, select: { name: true } }))?.name
    : undefined;
  const placerId = ((canvas.metadata ?? {}) as { notionImport?: StoredNotionMeta }).notionImport?.placedBy ?? canvas.createdBy;
  const placer = placerId && placerId !== viewerId
    ? await db.user.findFirst({ where: { id: placerId, workspaceId }, select: { name: true, email: true } })
    : null;
  return {
    channelId: canvas.channelId,
    folderId: canvas.folderId,
    ...(channelName ? { channelName } : {}),
    ...(folderName ? { folderName } : {}),
    ...(placer ? { placedBy: placer.name || placer.email } : {}),
  };
}

/** Folders in a channel the user is in (Organise's folder step). */
export async function listChannelFolders(userId: string, workspaceId: string, channelId: string): Promise<Array<{ id: string; name: string }> | null> {
  const member = await db.channelParticipant.findFirst({ where: { channelId, userId }, select: { id: true } });
  if (!member) return null;
  return db.canvasFolder.findMany({ where: { workspaceId, channelId }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
}

/** Channels a user can put pages into: regular channels they're in, not archived. */
export async function listPlaceableChannels(userId: string, workspaceId: string): Promise<Array<{ id: string; name: string; members: number }>> {
  const channels = await db.channel.findMany({
    where: { workspaceId, isArchived: false, scopeType: 'DEFAULT', participants: { some: { userId } } },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const counts = await db.channelParticipant.groupBy({
    by: ['channelId'],
    where: { channelId: { in: channels.map(c => c.id) } },
    _count: { _all: true },
  });
  const members = new Map(counts.map(c => [c.channelId, c._count._all]));
  return channels.map(c => ({ ...c, members: members.get(c.id) ?? 0 }));
}

// ---------------------------------------------------------------------------------------------
// Page tree from file layout: "Page <id>.md" owns the folder "Page <id>/".
// ---------------------------------------------------------------------------------------------
function buildTree(root: string, files: string[]): NotionNode[] {
  const rel = files.map(f => path.relative(root, f));
  const mds = rel.filter(f => f.endsWith('.md'));
  // Notion writes "<db>.csv" (visible columns) and "<db>_all.csv" (all columns): keep one per db.
  const csvs = rel.filter(f => f.endsWith('.csv') && !f.endsWith('_all.csv'));
  const ownerOfFolder = new Map<string, string>();
  for (const f of [...mds, ...csvs]) ownerOfFolder.set(f.replace(/\.(md|csv)$/, ''), f);

  const nodes = new Map<string, NotionNode>();
  for (const f of [...mds, ...csvs]) {
    const base = path.basename(f).replace(/\.(md|csv)$/, '');
    const id = NOTION_ID.exec(base)?.[1];
    nodes.set(f, {
      key: id ?? f,
      kind: f.endsWith('.csv') ? 'database' : 'page',
      relPath: f,
      title: cleanTitle(base),
      parentRelPath: ownerOfFolder.get(path.dirname(f)) ?? null,
    });
  }
  // Database rows live inside their database's canvas (table on top, each row's content below), so a
  // to-do list stays one page. A row's own sub-pages hang off the database instead.
  for (const node of nodes.values()) {
    const parent = node.parentRelPath ? nodes.get(node.parentRelPath) : undefined;
    if (node.kind === 'page' && parent?.kind === 'database') node.rowOf = parent.relPath;
  }
  for (const node of nodes.values()) {
    const parent = node.parentRelPath ? nodes.get(node.parentRelPath) : undefined;
    if (parent?.rowOf) node.parentRelPath = parent.rowOf;
  }
  return [...nodes.values()].sort((a, b) => a.relPath.split('/').length - b.relPath.split('/').length);
}

// ---------------------------------------------------------------------------------------------
// Import: pass 1 creates every canvas (so links can resolve), pass 2 writes content.
// ---------------------------------------------------------------------------------------------
/**
 * Pages this import is waiting on (they failed: no creator on Spaces, no full access) and pages it brought
 * into Spaces for the first time — so people waiting on those can be told.
 */
export interface NotionImportEvents {
  waiting: Array<{ key: string; title: string }>;
  arrived: Array<{ key: string; title: string }>;
}

export async function importNotionTree(root: string, target: NotionImportTarget, plan: NotionImportPlan, events?: NotionImportEvents): Promise<NotionImportSummary> {
  const { nodes, owners, createdBy, commentsByPage, usersById: notionUsers, failures } = await loadStaged(root, target.workspaceId);
  const summary: NotionImportSummary = {
    created: 0, updated: 0, joined: 0, skipped: 0, folders: 0, attachments: 0, comments: 0, accessRemoved: [], warnings: [],
    pagesRead: nodes.length, rowsInTables: nodes.filter(n => n.rowOf).length,
    failed: failures.map(({ pageId: _page, ...f }) => f), unresolvedUsers: [], canvases: [],
  };
  const incomplete = new Set(failures.flatMap(f => (f.pageId ? [f.pageId] : [])));
  const kept = new Set<string>(); // Notion keys whose existing canvas was left untouched
  if (nodes.length === 0) throw new Error('No pages found in Notion.');

  // Report Notion creators with no Spaces account (their pages aren't imported).
  const unresolved = new Map<string, { name: string; email?: string }>();
  const commentAuthors = [...commentsByPage.values()].flat().map(c => c.authorId);
  for (const id of new Set([...createdBy.values(), ...commentAuthors])) {
    if (id && !owners.has(id)) {
      const u = notionUsers.get(id);
      if (u) unresolved.set(id, { name: u.name, email: u.email });
    }
  }
  summary.unresolvedUsers = [...unresolved.values()];

  const byPath = new Map(nodes.map(n => [n.relPath, n]));
  const canvasNodes = nodes.filter(n => !n.rowOf);
  // A row's comments are shown on its database's canvas.
  for (const row of nodes) {
    if (!row.rowOf) continue;
    const dbKey = byPath.get(row.rowOf)?.key;
    if (dbKey) commentsByPage.set(dbKey, (commentsByPage.get(dbKey) ?? []).concat(commentsByPage.get(row.key) ?? []));
  }

  // Channels chosen in Organise, checked again here: regular, not archived, and the importer is in them.
  const placeChannels = new Map<string, { id: string; projectId: string }>();
  const chosen = uniqueIds(Object.values(plan.placements ?? {}).map(p => p.channelId ?? undefined));
  if (chosen.length) {
    const rows = await db.channel.findMany({
      where: { id: { in: chosen }, workspaceId: target.workspaceId, isArchived: false, scopeType: 'DEFAULT', participants: { some: { userId: plan.userId } } },
      select: { id: true, projectId: true },
    });
    rows.forEach(c => placeChannels.set(c.id, c));
  }
  // The folder each placed page goes into: an existing one in its channel, or one created now.
  const placeFolders = new Map<string, string | null>();
  for (const [key, choice] of Object.entries(plan.placements ?? {})) {
    const channel = choice.channelId ? placeChannels.get(choice.channelId) : undefined;
    if (!channel) continue;
    const name = choice.newFolder?.trim();
    if (name) placeFolders.set(key, await channelFolder(channel, name, plan.userId, target.workspaceId, summary));
    else if (choice.folderId) {
      const folder = await db.canvasFolder.findFirst({ where: { id: choice.folderId, channelId: channel.id, workspaceId: target.workspaceId }, select: { id: true } });
      placeFolders.set(key, folder?.id ?? null);
    }
  }

  // Pages whose creator isn't on Spaces but that were already imported: that canvas keeps its creator,
  // and this import joins it like any other existing page instead of failing.
  const alreadyIn = new Map<string, string>();
  for (const node of canvasNodes) {
    if (owners.get(createdBy.get(node.key) ?? '')) continue;
    const existingCreator = await canvasCreator(node.key, target.workspaceId);
    if (existingCreator) alreadyIn.set(node.key, existingCreator);
  }

  const placementOf = (node: NotionNode): Placement => {
    // Owned by its Notion creator. With no creator on Spaces: the canvas's creator when it's already in
    // Spaces, otherwise the importer (who has full access — anyone else was skipped).
    const { userId } = plan;
    const creator = owners.get(createdBy.get(node.key) ?? '')?.id;
    const owner = creator ?? alreadyIn.get(node.key) ?? userId;
    const joins = owner !== userId;
    // Their Notion level on someone else's page: full access → owner (they can share and remove people
    // in Notion too), can view → viewer, anything else → editor. The creator stays the canvas's creator.
    const level = joins ? plan.access?.[node.key] : undefined;
    const coOwner = joins && level === 'full';
    const commentOnly = joins && level === 'comment';
    const viewOnly = joins && level === 'view';
    const base: Placement = {
      channelId: null, projectId: null,
      ownerIds: coOwner ? [owner, userId] : [owner],
      editorIds: joins && !coOwner && !commentOnly && !viewOnly ? [userId] : [],
      commenterIds: commentOnly ? [userId] : [],
      viewerIds: viewOnly ? [userId] : [],
      creatorKnown: Boolean(creator),
    };
    // Only the page's Notion creator decides where it goes.
    const choice = plan.placements?.[node.key];
    if (!choice || joins) return base;
    const channel = choice.channelId ? placeChannels.get(choice.channelId) : undefined;
    if (!channel) return { ...base, placed: true };
    return {
      ...base, placed: true,
      channelId: channel.id, projectId: channel.projectId,
      folderId: placeFolders.get(node.key) ?? null,
    };
  };
  // A database's rows are written inside its canvas: say how many, for History.
  const rowsOf = (node: NotionNode) => (node.kind === 'database' ? { rows: nodes.filter(r => r.rowOf === node.relPath).length } : {});
  // Where a canvas is now, for History: "My Canvases" or "#channel › folder".
  const channelNames = new Map<string, string>();
  const folderNames = new Map<string, string>();
  const whereOf = async (canvasId: string): Promise<string> => {
    const c = await db.canvas.findUnique({ where: { id: canvasId }, select: { channelId: true, folderId: true } });
    if (!c?.channelId) return 'My Canvases';
    if (!channelNames.has(c.channelId)) {
      channelNames.set(c.channelId, (await db.channel.findFirst({ where: { id: c.channelId, workspaceId: target.workspaceId }, select: { name: true } }))?.name ?? 'channel');
    }
    if (c.folderId && !folderNames.has(c.folderId)) {
      folderNames.set(c.folderId, (await db.canvasFolder.findFirst({ where: { id: c.folderId, workspaceId: target.workspaceId }, select: { name: true } }))?.name ?? '');
    }
    const folder = c.folderId ? folderNames.get(c.folderId) : '';
    return `#${channelNames.get(c.channelId)}${folder ? ` › ${folder}` : ''}`;
  };
  // Everyone who can open the canvas now, with their role (History's Access column).
  const accessList = async (canvasId: string): Promise<{ sharedWith: string[]; people: Array<{ email: string; role: string }> }> => {
    const parts = (await db.canvasParticipant.findMany({ where: { canvasId }, select: { userId: true, role: true } }))
      .filter((p): p is { userId: string; role: string } => Boolean(p.userId));
    const emails = new Map((await db.user.findMany({ where: { id: { in: parts.map(p => p.userId) } }, select: { id: true, email: true } })).map(u => [u.id, u.email]));
    const people = parts.flatMap(p => (emails.get(p.userId) ? [{ email: emails.get(p.userId)!, role: p.role }] : []))
      .sort((a, b) => a.email.localeCompare(b.email));
    return { sharedWith: people.map(p => p.email), people };
  };

  // A page is imported under its own Notion creator. One who isn't on Spaces (or can't be identified, e.g.
  // Notion AI's pages) leaves it to an importer with full access; anyone else gets a failure, never the page.
  const ownerless = (node: NotionNode): string | null => {
    if (owners.get(createdBy.get(node.key) ?? '')) return null;
    if (plan.access?.[node.key] === 'full') return null; // the importer owns it until its creator joins and imports
    if (alreadyIn.has(node.key)) return null; // already in Spaces: join it with their Notion level
    const creator = notionUsers.get(createdBy.get(node.key) ?? '');
    return creator
      ? `Not imported yet: its Notion creator (${creator.name}${creator.email ? `, ${creator.email}` : ''}) isn't on Spaces. When ${creator.name}, or someone with full access, imports it, you'll be notified. Then import again to get your access.`
      : 'Not imported yet: its Notion creator couldn’t be identified. When someone with full access imports it, you’ll be notified. Then import again to get your access.';
  };

  for (const node of canvasNodes) {
    const noOwner = ownerless(node);
    if (noOwner) {
      summary.failed.push({ what: node.kind, title: node.title, reason: noOwner });
      events?.waiting.push({ key: node.key, title: node.title });
      continue;
    }
    const placement = placementOf(node);
    // A folder only when one was chosen in Organise; otherwise the top level of the channel or of My Canvases.
    const folderId = placement.placed && placement.channelId ? placement.folderId ?? null : null;
    const result = await findOrCreateCanvas(node, folderId, placement, target);
    node.canvasId = result.id;
    node.created = result.created;
    node.joinedOnly = result.joinedOnly;
    node.moved = result.moved;
    if (result.created) events?.arrived.push({ key: node.key, title: node.title });
  }

  // Links to a row land on its database's canvas.
  for (const row of nodes) if (row.rowOf) row.canvasId = byPath.get(row.rowOf)?.canvasId;
  const resolveRef = notionRefResolver(nodes, target.workspaceId);

  for (const node of canvasNodes) {
    if (!node.canvasId) continue; // not imported (no owner on Spaces)
    const canvasId = node.canvasId;
    const placement = placementOf(node);
    const ownerEmail = owners.get(createdBy.get(node.key) ?? '')?.email;
    if (node.joinedOnly) {
      // The canvas isn't rewritten, but a person was just added — keep search access in step.
      await enqueueCanvasPermissionRefresh(canvasId).catch(err => summary.warnings.push(`Search access refresh failed for "${node.title}": ${String(err)}`));
      summary.joined++;
      summary.canvases.push({ title: node.title, url: getCanvasUrl(canvasId, target.workspaceId), status: 'joined', access: 'public', ownerEmail, ...rowsOf(node), where: await whereOf(canvasId), ...(await accessList(canvasId)) });
      continue;
    }
    // Notion didn't give us all of this page (or one of a database's rows): never overwrite an existing
    // canvas with that — keep it as it was. A new canvas gets what we have, so links still land.
    const partial = incomplete.has(node.key) || nodes.some(row => row.rowOf === node.relPath && incomplete.has(row.key));
    if (partial && !node.created) {
      kept.add(node.key);
      for (const row of nodes) if (row.rowOf === node.relPath) kept.add(row.key);
      await withPageLock(target.workspaceId, node.key, () => mergeNotionMeta(canvasId, importMeta(placement, plan))); // still visible to them in Notion
      summary.skipped++;
      continue;
    }
    try {
      const raw = await fs.readFile(path.join(root, node.relPath), 'utf8');
      let markdown = node.kind === 'database'
        ? await databaseToMarkdown(raw, node, nodes, root, resolveRef, canvasId, target, summary)
        : await pageToMarkdown(raw, node, root, resolveRef, canvasId, target, summary);

      const parent = node.parentRelPath ? byPath.get(node.parentRelPath) : undefined;
      if (parent?.canvasId) {
        markdown = `↑ [${mdText(parent.title)}](${canvasPath(parent.canvasId, target.workspaceId)})\n\n${markdown}`;
      }

      const parsed = await convertMarkdownToBlockNote(markdown);
      resolveMentionTokens(parsed as unknown[], id => owners.get(id), id => notionUsers.get(id)?.name ?? 'Unknown');
      const blocks = toJsonSafeValue(parsed) as unknown as Prisma.InputJsonValue;
      // Read and rewrite the canvas's import record under the page lock, so another person importing this
      // page at the same moment can't write back an older copy and drop what this import added.
      const unchanged = await withPageLock(target.workspaceId, node.key, async () => {
        const previous = (await db.canvas.findUnique({ where: { id: canvasId }, select: { metadata: true } }))?.metadata as
          { notionImport?: StoredNotionMeta } | null;
        // Same content and no new Notion comments as last time: leave the canvas (and any edits made in Spaces) alone.
        const known = new Set(previous?.notionImport?.commentIds ?? []);
        const newComments = (commentsByPage.get(node.key) ?? []).some(c => !known.has(c.id));
        if (!node.created && previous?.notionImport?.checksum === sha(markdown) && !newComments) {
          await mergeNotionMeta(canvasId, importMeta(placement, plan));
          return true;
        }
        const stored = previous?.notionImport ?? {};
        const notionMeta = (comments: { commentThreads: Record<string, string>; commentIds: string[] }) => ({
          notionImport: {
            ...stored, key: node.key, path: node.relPath, kind: node.kind, access: 'private', checksum: sha(markdown),
            importedAt: new Date().toISOString(), ...mergedMeta(stored, importMeta(placement, plan)), ...comments,
          },
        });
        await db.canvas.update({
          where: { id: canvasId },
          data: {
            title: node.title,
            content: blocks,
            lastEditedBy: placement.ownerIds[0],
            lastEditedAt: new Date(),
            metadata: notionMeta({ commentThreads: previous?.notionImport?.commentThreads ?? {}, commentIds: previous?.notionImport?.commentIds ?? [] }),
          },
        });
        const commentState = await importComments({
          canvasId,
          blocks: blocks as unknown as BlockNoteBlock[],
          comments: commentsByPage.get(node.key) ?? [],
          threads: previous?.notionImport?.commentThreads ?? {},
          importedIds: new Set(previous?.notionImport?.commentIds ?? []),
          authorOf: id => owners.get(id ?? '')?.id,
          nameOf: id => notionUsers.get(id ?? '')?.name ?? 'Unknown',
          userOf: id => owners.get(id),
          fallbackUserId: placement.ownerIds[0],
          workspaceId: target.workspaceId,
          summary,
        });
        if (commentState) {
          await db.canvas.update({
            where: { id: canvasId },
            data: {
              content: blocks, // now carries the comment highlights (marked by importComments)
              metadata: notionMeta(commentState),
            },
          });
        }
        return false;
      });
      if (unchanged) {
        // Already in Spaces with the same Notion content: not rewritten, but still listed (and shown as moved if it was).
        summary.canvases.push({
          title: node.title,
          url: getCanvasUrl(canvasId, target.workspaceId),
          status: 'unchanged',
          ...(node.moved ? { moved: true } : {}),
          ...rowsOf(node),
          access: 'private',
          ownerEmail,
          where: await whereOf(canvasId),
          ...(await accessList(canvasId)),
        });
        continue;
      }
      const ysweetOk = node.created
        ? await initializeYSweetDoc(canvasId, blocks as unknown as BlockNoteBlock[], placement.ownerIds[0])
        : await syncToYSweet(canvasId, blocks as unknown as BlockNoteBlock[], placement.ownerIds[0]);
      if (!ysweetOk) summary.warnings.push(`Y-Sweet sync failed for "${node.title}" (DB content is saved; the editor may show it empty)`);

      await vespaQueue
        .addJob({ schema: fileSchema, docId: canvasId, jobType: 'feed', userId: placement.ownerIds[0], workspaceId: target.workspaceId, app: SubApp.CANVAS })
        .catch(err => summary.warnings.push(`Vespa queue failed for "${node.title}": ${String(err)}`));

      node.created ? summary.created++ : summary.updated++;
      summary.canvases.push({
        title: node.title,
        url: getCanvasUrl(canvasId, target.workspaceId),
        status: node.created ? 'created' : 'updated',
        ...(node.moved ? { moved: true } : {}),
        ...rowsOf(node),
        access: 'private',
        ownerEmail,
        where: await whereOf(canvasId),
        ...(await accessList(canvasId)),
      });
    } catch (error) {
      // One bad page must not stop the rest of the import.
      logger.error('[NotionImport] Failed to write canvas', error, { canvasId, title: node.title });
      summary.failed.push({ what: node.kind, title: node.title, reason: `Could not be written: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  // An import contains every page the user can see in Notion. A page they saw before but not now means
  // they lost access in Notion (or it was deleted) — take their access away here too, unless they created it.
  // Only canvases from the same Notion workspace, and only access an import gave them (not a share made in Spaces).
  if (plan.notionWorkspaceId) {
    const importer = plan.userId;
    const seenNow = new Set(nodes.map(n => n.key));
    const before = await db.canvas.findMany({
      where: {
        workspaceId: target.workspaceId,
        AND: [
          { metadata: { path: ['notionImport', 'seenBy'], array_contains: [importer] } },
          { metadata: { path: ['notionImport', 'notionWorkspaceId'], equals: plan.notionWorkspaceId } },
        ],
      },
      select: { id: true, createdBy: true, metadata: true },
    });
    for (const c of before) {
      const key = ((c.metadata ?? {}) as { notionImport?: StoredNotionMeta }).notionImport?.key;
      if (!key || seenNow.has(key) || c.createdBy === importer) continue;
      const removed = await withPageLock(target.workspaceId, key, async () => {
        // Re-read under the lock: the copy listed above may be stale by now.
        const meta = ((await db.canvas.findUnique({ where: { id: c.id }, select: { metadata: true } }))?.metadata ?? {}) as
          { notionImport?: StoredNotionMeta } & Record<string, unknown>;
        const gone = (meta.notionImport?.granted ?? []).includes(importer)
          && (await db.canvasParticipant.deleteMany({ where: { canvasId: c.id, userId: importer } })).count > 0;
        await db.canvas.update({
          where: { id: c.id },
          data: { metadata: toJsonSafeValue({ ...meta, notionImport: { ...meta.notionImport, seenBy: (meta.notionImport?.seenBy ?? []).filter(u => u !== importer), granted: (meta.notionImport?.granted ?? []).filter(u => u !== importer) } }) as unknown as Prisma.InputJsonValue },
        });
        return gone;
      });
      if (!removed) continue;
      // The canvas link, not its title: the title is sealed and the summary is stored in Redis.
      const canvasUrl = getCanvasUrl(c.id, target.workspaceId);
      summary.accessRemoved.push(canvasUrl);
      // Without this they'd lose the canvas but could still find it in search.
      await enqueueCanvasPermissionRefresh(c.id).catch(err => summary.warnings.push(`Search access refresh failed for ${canvasUrl}: ${String(err)}`));
    }
  }
  failures.forEach((f, i) => { if (f.pageId && kept.has(f.pageId)) summary.failed[i]!.kept = true; });
  return summary;
}

/** What an import records on a canvas: who saw it in Notion, which access it granted, and from which Notion workspace. */
interface StoredNotionMeta {
  key?: string;
  checksum?: string;
  seenBy?: string[];
  granted?: string[]; // user ids this import added as participants (the only access an import may later take away)
  notionWorkspaceId?: string;
  commentThreads?: Record<string, string>;
  commentIds?: string[];
  placedBy?: string; // user who last chose where this canvas lives (its Notion creator)
}

function importMeta(placement: Placement, plan: NotionImportPlan): Pick<StoredNotionMeta, 'seenBy' | 'granted' | 'notionWorkspaceId'> {
  return {
    seenBy: [plan.userId],
    granted: uniqueIds([...placement.ownerIds, ...placement.editorIds, ...placement.commenterIds, ...placement.viewerIds]),
    ...(plan.notionWorkspaceId ? { notionWorkspaceId: plan.notionWorkspaceId } : {}),
  };
}

/** Each import adds to what's recorded: every importer joins. */
function mergedMeta(stored: StoredNotionMeta, add: ReturnType<typeof importMeta>): Pick<StoredNotionMeta, 'seenBy' | 'granted' | 'notionWorkspaceId'> {
  return {
    seenBy: uniqueIds([...(stored.seenBy ?? []), ...(add.seenBy ?? [])]),
    granted: uniqueIds([...(stored.granted ?? []), ...(add.granted ?? [])]),
    ...(add.notionWorkspaceId ?? stored.notionWorkspaceId ? { notionWorkspaceId: add.notionWorkspaceId ?? stored.notionWorkspaceId } : {}),
  };
}

async function mergeNotionMeta(canvasId: string, add: ReturnType<typeof importMeta>): Promise<void> {
  const meta = ((await db.canvas.findUnique({ where: { id: canvasId }, select: { metadata: true } }))?.metadata ?? {}) as
    { notionImport?: StoredNotionMeta } & Record<string, unknown>;
  const stored = meta.notionImport ?? {};
  await db.canvas.update({
    where: { id: canvasId },
    data: { metadata: toJsonSafeValue({ ...meta, notionImport: { ...stored, ...mergedMeta(stored, add) } }) as unknown as Prisma.InputJsonValue },
  });
}

// ---------------------------------------------------------------------------------------------
// Owners: Notion creator → Spaces user by email.
// ---------------------------------------------------------------------------------------------
async function readManifest(root: string): Promise<NotionManifest | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(root, NOTION_MANIFEST_FILE), 'utf8')) as NotionManifest;
  } catch {
    return null; // no manifest → everything is owned by the importer
  }
}

async function resolveOwners(notionUsers: NotionUser[], workspaceId: string): Promise<Map<string, SpacesUserRef>> {
  const byNotionId = new Map<string, SpacesUserRef>();
  const emails = [...new Set(notionUsers.map(u => u.email).filter((e): e is string => Boolean(e)))];
  if (emails.length === 0) return byNotionId;
  const users = await db.user.findMany({
    where: { workspaceId, email: { in: emails, mode: 'insensitive' } },
    select: { id: true, name: true, email: true, displayName: true },
  });
  const byEmail = new Map(users.map(u => [u.email.toLowerCase(), u]));
  for (const nu of notionUsers) {
    const match = nu.email ? byEmail.get(nu.email) : undefined;
    if (match) {
      byNotionId.set(nu.id, {
        id: match.id, name: match.name ?? match.email, email: match.email, display: match.displayName || match.name || match.email,
      });
    }
  }
  return byNotionId;
}

/** Notion user ids that map to a Spaces user in this workspace (by email): only their pages can be imported. */
export async function notionUsersOnSpaces(notionUsers: NotionUser[], workspaceId: string): Promise<Set<string>> {
  return new Set((await resolveOwners(notionUsers, workspaceId)).keys());
}

// ---------------------------------------------------------------------------------------------
// Transforms
// ---------------------------------------------------------------------------------------------
async function pageToMarkdown(
  raw: string,
  node: NotionNode,
  root: string,
  resolveRef: (notionId: string) => Promise<string>,
  canvasId: string,
  target: NotionImportTarget,
  summary: NotionImportSummary,
): Promise<string> {
  let md = raw.replace(/^#\s+.*\n+/, ''); // leading "# Title" is the canvas title already
  const dir = path.dirname(node.relPath);
  const replacements: Array<[string, string]> = [];
  for (const m of md.matchAll(/(!?)\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)/g)) {
    const [whole, bang, label, href] = m;
    // Notion page references → always an internal route.
    if (href.startsWith(NOTION_REF_PREFIX)) {
      replacements.push([whole, `[${label}](${await resolveRef(href.slice(NOTION_REF_PREFIX.length))})`]);
      continue;
    }
    if (/^(https?:|mailto:|#)/i.test(href)) continue;
    // Anything else relative is a file the collector downloaded next to the page — and only that:
    // never a path outside the staging folder, and never the manifest (it lists people's emails).
    const abs = path.resolve(root, dir, safeDecode(href));
    const inside = path.relative(path.resolve(root), abs);
    const staysInside = inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside);
    if (!staysInside || path.basename(abs) === NOTION_MANIFEST_FILE) {
      replacements.push([whole, label || path.basename(abs)]);
      summary.warnings.push(`"${node.title}": ignored a link that isn't a file from this page (${href})`);
      continue;
    }
    if (!(await exists(abs))) {
      replacements.push([whole, label || path.basename(abs)]);
      summary.warnings.push(`"${node.title}": could not resolve link ${href}`);
      continue;
    }
    const attachmentId = await uploadAttachment(abs, canvasId, target, summary);
    const isImage = bang === '!' || IMAGE_EXT.test(abs);
    replacements.push([whole, isImage
      ? `![${label || path.basename(abs)}](${attachmentId})`
      : `[${label || path.basename(abs)}](/api/attachments/${encodeURIComponent(attachmentId)}/download)`]);
  }
  for (const [from, to] of replacements) md = md.split(from).join(to);
  return md;
}

/**
 * Notion page id → Spaces route: its canvas from this import, else one imported earlier into this
 * workspace (looked up once per id), else the canvas route for an id that doesn't exist — "not
 * found", never a link out to Notion.
 */
function notionRefResolver(nodes: NotionNode[], workspaceId: string): (notionId: string) => Promise<string> {
  const inImport = new Map(nodes.filter(n => n.canvasId).map(n => [n.key, n.canvasId!]));
  const earlier = new Map<string, Promise<string | undefined>>();
  return async notionId => {
    let canvasId = inImport.get(notionId);
    if (!canvasId) {
      if (!earlier.has(notionId)) {
        earlier.set(notionId, db.canvas.findFirst({ where: { workspaceId, ...byNotionKey(notionId) }, select: { id: true } }).then(c => c?.id));
      }
      canvasId = await earlier.get(notionId);
    }
    return canvasPath(canvasId ?? `notion-${notionId}`, workspaceId);
  };
}

const byNotionKey = (key: string) => ({ metadata: { path: ['notionImport', 'key'], equals: key } });

/**
 * A database as one canvas: the table of rows (a static snapshot of its properties), then each
 * row's own content under a heading, so a to-do list reads as a single page.
 */
async function databaseToMarkdown(
  raw: string,
  node: NotionNode,
  nodes: NotionNode[],
  root: string,
  resolveRef: (notionId: string) => Promise<string>,
  canvasId: string,
  target: NotionImportTarget,
  summary: NotionImportSummary,
): Promise<string> {
  const rows = parseCsv(raw.replace(/^\uFEFF/, ''));
  if (rows.length === 0) return '_Empty database._';
  const [header, ...body] = rows;
  const cell = (v: string) => mdText(v.replace(/ \([^)]*[0-9a-f]{32}[^)]*\)/gi, '')).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const table = [
    `> 🗂️ Imported from a Notion database (${body.length} rows). Typed properties, views, relations and rollups are not supported in Canvas yet — this is a static snapshot.`,
    '',
    `| ${header.map(cell).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...body.map(r => `| ${header.map((_, i) => cell(r[i] ?? '')).join(' | ')} |`),
  ];

  // Rows in table order; any the table didn't list (title mismatch) follow at the end.
  const rowNodes = nodes.filter(n => n.rowOf === node.relPath);
  const order = new Map(body.map((r, i) => [r[0] ?? '', i]));
  rowNodes.sort((a, b) => (order.get(a.title) ?? Infinity) - (order.get(b.title) ?? Infinity));
  const sections: string[] = [];
  for (const row of rowNodes) {
    let rowRaw: string;
    try {
      rowRaw = await fs.readFile(path.join(root, row.relPath), 'utf8');
    } catch {
      continue;
    }
    const content = demoteHeadings((await pageToMarkdown(rowRaw, row, root, resolveRef, canvasId, target, summary)).trim());
    if (content) sections.push(`## ${mdText(row.title)}\n\n${content}`);
  }
  return [...table, ...(sections.length ? ['', '---', '', sections.join('\n\n')] : [])].join('\n');
}

/** A row's headings sit under its "## Title": shift them down one level (capped at ###), outside code fences. */
function demoteHeadings(md: string): string {
  let inFence = false;
  return md
    .split('\n')
    .map(line => {
      if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
      if (inFence) return line;
      return line.replace(/^(#{1,6})(\s)/, (_m, hashes: string, space: string) => `${'#'.repeat(Math.min(hashes.length + 1, 3))}${space}`);
    })
    .join('\n');
}

// ---------------------------------------------------------------------------------------------
// Comments: each Notion discussion → one canvas comment thread, anchored to the matching block.
// ---------------------------------------------------------------------------------------------
async function importComments(input: {
  canvasId: string;
  blocks: BlockNoteBlock[];
  comments: NotionComment[];
  threads: Record<string, string>; // Notion discussion id → canvas thread id (from earlier runs)
  importedIds: Set<string>; // Notion comment ids already imported
  authorOf: (notionUserId?: string) => string | undefined;
  nameOf: (notionUserId?: string) => string;
  userOf: (notionUserId: string) => SpacesUserRef | undefined;
  fallbackUserId: string;
  workspaceId: string;
  summary: NotionImportSummary;
}): Promise<{ commentThreads: Record<string, string>; commentIds: string[] } | null> {
  const flat = flattenBlocks(input.blocks);
  const anchorFor = (text?: string | null): string => {
    const probe = text?.trim().slice(0, 60);
    return (probe && flat.find(b => b.text.includes(probe))?.id) || flat[0]?.id || 'root';
  };

  // A re-run regenerates the canvas with new block ids — move earlier threads onto the new blocks.
  // The stored anchorText is sealed, so the anchor comes from this run's Notion comments: the
  // discussion's first comment carries the same text the thread was created with (stored cut to
  // 200 chars, cut the same way here). A discussion no longer in Notion moves to the first block.
  const earlierThreadIds = Object.values(input.threads);
  if (earlierThreadIds.length) {
    const anchorByThreadId = new Map<string, string | null>();
    for (const [discussionId, threadId] of Object.entries(input.threads)) {
      const firstComment = [...input.comments]
        .filter(c => c.discussionId === discussionId)
        .sort((a, b) => a.createdTime.localeCompare(b.createdTime))[0];
      anchorByThreadId.set(threadId, firstComment?.anchorText?.slice(0, 200) ?? null);
    }
    const earlier = await db.canvasCommentThread.findMany({ where: { id: { in: earlierThreadIds } }, select: { id: true } });
    for (const th of earlier) {
      const anchorText = anchorByThreadId.get(th.id) ?? null;
      const blockId = anchorFor(anchorText);
      await db.canvasCommentThread.update({ where: { id: th.id }, data: { blockId } });
      markCommentedText(input.blocks, blockId, anchorText, th.id);
    }
  }

  // "@Spaces display name" + mentionedUserIds is how Spaces stores (and renders) a comment mention.
  const renderBody = (c: NotionComment, author?: string): { body: string; mentionedUserIds: string } => {
    const ids: string[] = [];
    const text = c.text.replace(USER_MENTION_TOKEN, (_m, notionId: string) => {
      const user = input.userOf(notionId);
      if (!user) return `@${input.nameOf(notionId)}`;
      ids.push(user.id);
      return `@${user.display}`;
    });
    return {
      body: author ? text : `${input.nameOf(c.authorId)} (from Notion): ${text}`,
      mentionedUserIds: JSON.stringify([...new Set(ids)]),
    };
  };

  // Comments imported by an earlier run (before mentions were mapped) get their mentions fixed in place.
  const earlierComments = input.comments.filter(c => input.importedIds.has(c.id) && c.text.includes('⟦@u:'));
  if (earlierComments.length && earlierThreadIds.length) {
    const stored = await db.canvasComment.findMany({ where: { threadId: { in: earlierThreadIds } }, select: { id: true, body: true, mentionedUserIds: true } });
    // body is sealed: rows are matched and "did it change" decided on digests of the text.
    const storedFacts = await readFacts('CanvasComment', stored, { body: { textDigest: derive.textDigest } }, input.workspaceId);
    const storedWithDigest = stored.map((r, i) => ({ ...r, bodyDigest: storedFacts[i]?.body?.textDigest }));
    for (const c of earlierComments) {
      const author = input.authorOf(c.authorId);
      const legacy = author ? c.plainText : `${input.nameOf(c.authorId)} (from Notion): ${c.plainText}`;
      const legacyDigest = sha256Hex(legacy);
      const row = storedWithDigest.find(r => r.bodyDigest === legacyDigest);
      if (!row) continue;
      const next = renderBody(c, author);
      if (row.bodyDigest !== sha256Hex(next.body) || row.mentionedUserIds !== next.mentionedUserIds) {
        await db.canvasComment.update({ where: { id: row.id }, data: next });
      }
    }
  }

  const fresh = input.comments.filter(c => !input.importedIds.has(c.id) && c.text.trim());
  if (fresh.length === 0) {
    return earlierThreadIds.length ? { commentThreads: input.threads, commentIds: [...input.importedIds] } : null;
  }
  const connectId = await resolveCanvasConnectId(db, input.canvasId);

  const threads = { ...input.threads };
  const byDiscussion = new Map<string, NotionComment[]>();
  for (const c of [...fresh].sort((a, b) => a.createdTime.localeCompare(b.createdTime))) {
    byDiscussion.set(c.discussionId, [...(byDiscussion.get(c.discussionId) ?? []), c]);
  }

  for (const [discussionId, comments] of byDiscussion) {
    let threadId = threads[discussionId];
    const isNewThread = !threadId || !(await db.canvasCommentThread.findUnique({ where: { id: threadId }, select: { id: true } }));
    const first = comments[0];
    if (isNewThread) {
      threadId = uuidv4();
      await db.canvasCommentThread.create({
        data: {
          id: threadId,
          workspaceId: input.workspaceId,
          canvasId: input.canvasId,
          blockId: anchorFor(first.anchorText),
          anchorText: first.anchorText?.slice(0, 200) ?? null,
          commentCount: 0,
          status: 'OPEN',
          createdBy: input.authorOf(first.authorId) ?? input.fallbackUserId,
          createdAt: new Date(first.createdTime),
          ...(connectId ? { canvasConnectId: connectId } : {}),
        },
      });
      threads[discussionId] = threadId;
      markCommentedText(input.blocks, anchorFor(first.anchorText), first.anchorText, threadId);
    }
    let initialId: string | null = null;
    for (const [i, c] of comments.entries()) {
      const author = input.authorOf(c.authorId);
      const id = uuidv4();
      await db.canvasComment.create({
        data: {
          id,
          workspaceId: input.workspaceId,
          threadId,
          canvasId: input.canvasId,
          // No Spaces account for the Notion author → posted by the importer, credited in the text.
          ...renderBody(c, author),
          isInitial: isNewThread && i === 0,
          createdBy: author ?? input.fallbackUserId,
          createdAt: new Date(c.createdTime),
          ...(connectId ? { canvasConnectId: connectId } : {}),
        },
      });
      if (isNewThread && i === 0) initialId = id;
      input.importedIds.add(c.id);
      input.summary.comments++;
    }
    await db.canvasCommentThread.update({
      where: { id: threadId },
      data: { commentCount: { increment: comments.length }, ...(initialId ? { initialCommentId: initialId } : {}) },
    });
  }
  return { commentThreads: threads, commentIds: [...input.importedIds] };
}

/**
 * Turn `⟦@u:<notionUserId>⟧` tokens (written by the collector for Notion user mentions and Person
 * properties) into Spaces mentions — or "@Name" text when the person has no Spaces account.
 * Mutates the BlockNote blocks in place: paragraph/heading/list content, table cells, children.
 */
function resolveMentionTokens(
  blocks: unknown[],
  userFor: (notionUserId: string) => SpacesUserRef | undefined,
  nameOf: (notionUserId: string) => string,
): void {
  type Inline = { type: string; text?: string; styles?: Record<string, unknown>; props?: Record<string, string>; content?: unknown };
  const expand = (items: Inline[]): Inline[] =>
    items.flatMap(item => {
      if (item.type !== 'text' || !item.text || !item.text.includes('⟦@u:')) return [item];
      const out: Inline[] = [];
      let last = 0;
      for (const m of item.text.matchAll(USER_MENTION_TOKEN)) {
        if (m.index! > last) out.push({ ...item, text: item.text.slice(last, m.index) });
        const user = userFor(m[1]);
        out.push(user
          ? { type: 'mention', props: { userId: user.id, username: user.name, userEmail: user.email, groupId: '', groupName: '' } }
          : { type: 'text', text: `@${nameOf(m[1])}`, styles: item.styles ?? {} });
        last = m.index! + m[0].length;
      }
      if (last < item.text.length) out.push({ ...item, text: item.text.slice(last) });
      return out;
    });
  const fixContent = (content: unknown): unknown => {
    if (Array.isArray(content)) return expand(content as Inline[]);
    const table = content as { type?: string; rows?: Array<{ cells: unknown[] }> } | null;
    if (table?.type === 'tableContent' && Array.isArray(table.rows)) {
      for (const row of table.rows) {
        row.cells = row.cells.map(cell => {
          if (Array.isArray(cell)) return expand(cell as Inline[]);
          const c = cell as { content?: unknown };
          if (c && Array.isArray(c.content)) c.content = expand(c.content as Inline[]);
          return cell;
        });
      }
    }
    return content;
  };
  for (const block of blocks as Array<{ content?: unknown; children?: unknown[] }>) {
    if (block.content !== undefined) block.content = fixContent(block.content);
    if (Array.isArray(block.children)) resolveMentionTokens(block.children, userFor, nameOf);
  }
}

/**
 * Put Spaces' comment highlight on the commented text: the `canvasCommentThread` style (rendered as
 * data-canvas-comment-thread-id) on exactly the anchor text when it sits inside one text run, else on
 * the block's text. Page-level comments (no anchor text) get no highlight, like in Notion.
 */
function markCommentedText(blocks: BlockNoteBlock[], blockId: string, anchorText: string | null | undefined, threadId: string): void {
  const anchor = anchorText?.trim();
  if (!anchor) return;
  type Inline = { type: string; text?: string; styles?: Record<string, unknown> };
  const find = (list: unknown[]): { content?: unknown; children?: unknown[] } | undefined => {
    for (const b of list as Array<{ id?: string; content?: unknown; children?: unknown[] }>) {
      if (b.id === blockId) return b;
      const inner = Array.isArray(b.children) ? find(b.children) : undefined;
      if (inner) return inner;
    }
    return undefined;
  };
  const block = find(blocks as unknown[]);
  if (!block || !Array.isArray(block.content)) return;
  const items = block.content as Inline[];
  const mark = (item: Inline): Inline => ({ ...item, styles: { ...(item.styles ?? {}), canvasCommentThread: threadId } });
  const idx = items.findIndex(i => i.type === 'text' && i.text?.includes(anchor));
  if (idx >= 0) {
    const item = items[idx];
    const at = item.text!.indexOf(anchor);
    const parts: Inline[] = [];
    if (at > 0) parts.push({ ...item, text: item.text!.slice(0, at) });
    parts.push(mark({ ...item, text: anchor }));
    if (at + anchor.length < item.text!.length) parts.push({ ...item, text: item.text!.slice(at + anchor.length) });
    items.splice(idx, 1, ...parts);
  } else {
    // Anchor spans several runs (e.g. around a mention) — highlight the block's text runs.
    block.content = items.map(i => (i.type === 'text' ? mark(i) : i));
  }
}

/** Every block (incl. nested) with its plain text, in document order. */
function flattenBlocks(blocks: BlockNoteBlock[]): Array<{ id: string; text: string }> {
  const out: Array<{ id: string; text: string }> = [];
  const textOf = (content: unknown): string =>
    Array.isArray(content)
      ? content.map(c => (typeof c === 'object' && c !== null ? ((c as { text?: string }).text ?? textOf((c as { content?: unknown }).content)) : '')).join('')
      : '';
  const walkBlocks = (list: unknown[]): void => {
    for (const b of list as Array<{ id?: string; content?: unknown; children?: unknown[] }>) {
      if (b.id) out.push({ id: b.id, text: textOf(b.content) });
      if (Array.isArray(b.children)) walkBlocks(b.children);
    }
  };
  walkBlocks(blocks as unknown[]);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Persistence — canvas + connect group (shared helper) + owner participants.
// ---------------------------------------------------------------------------------------------
async function findOrCreateCanvas(
  node: NotionNode,
  folderId: string | null,
  p: Placement,
  t: NotionImportTarget,
): Promise<{ id: string; created: boolean; joinedOnly?: boolean; moved?: boolean }> {
  // Two people importing this page together can't both create a canvas: the second waits, then finds the first one's.
  return withPageLock(t.workspaceId, node.key, () => findOrCreateCanvasLocked(node, folderId, p, t));
}

let pageLockRedis: ReturnType<typeof createRedisClient> | undefined;

/**
 * One import at a time per Notion page, for anything that reads a page's canvas and writes it back
 * (creating it, moving it, its import record). Others importing the same page wait; other pages don't.
 * Same lock as the Slack migration (withWaitingLock).
 */
async function withPageLock<T>(workspaceId: string, notionKey: string, fn: () => Promise<T>): Promise<T> {
  pageLockRedis ??= createRedisClient('notion-migration-page-lock');
  return withWaitingLock(pageLockRedis, `notionmig:pagelock:${workspaceId}:${notionKey}`, fn);
}

async function findOrCreateCanvasLocked(
  node: NotionNode,
  folderId: string | null,
  p: Placement,
  t: NotionImportTarget,
): Promise<{ id: string; created: boolean; joinedOnly?: boolean; moved?: boolean }> {
  const existing = await db.canvas.findFirst({
    where: { workspaceId: t.workspaceId, ...byNotionKey(node.key) },
    select: { id: true, visibility: true, createdBy: true, channelId: true, folderId: true, metadata: true },
  });

  if (existing && p.placed) {
    // Placed on Organise by its owner (its Notion creator, or the full-access importer who created the canvas).
    const moved = await placeExisting(existing, folderId, p);
    await ensureOwners(existing.id, p.ownerIds, t.workspaceId);
    return { id: existing.id, created: false, moved };
  }

  if (existing) {
    // A canvas made public in Spaces stays exactly as it is — everyone can already open it.
    if (existing.visibility === CanvasVisibility.PUBLIC) return { id: existing.id, created: false, joinedOnly: true };
    // Same Notion page, another person who can see it. Its Notion creator becomes (or stays) owner. Where the
    // canvas lives is the owner's choice: one already put in a channel stays there; one still in someone's
    // My Canvases moves to the top level, so the owner sees it. With no creator on Spaces, whoever created
    // the canvas keeps it; this importer (full access) just joins as owner.
    if (p.creatorKnown && existing.createdBy !== p.ownerIds[0]) {
      await db.canvas.update({
        where: { id: existing.id },
        data: { createdBy: p.ownerIds[0], ...(existing.channelId ? {} : { folderId: null }) },
      });
    }
    await ensureOwners(existing.id, p.ownerIds, t.workspaceId);
    // The importer has this page in Notion, so they join with their level there — owner (full access),
    // editor, or viewer. Joining never lowers a role they already have.
    if (p.ownerIds[0] !== t.userId) {
      const role = p.ownerIds.includes(t.userId)
        ? CanvasRole.OWNER
        : p.viewerIds.includes(t.userId) ? CanvasRole.VIEWER
          : p.commenterIds.includes(t.userId) ? CanvasRole.COMMENTER : CanvasRole.EDITOR;
      await ensureOwners(existing.id, [t.userId], t.workspaceId, role);
    }
    return { id: existing.id, created: false };
  }

  const canvasId = uuidv4();
  const connectId = newConnectId();
  const now = new Date();
  await createCanvasWithConnectGroupTx(
    {
      id: canvasId,
      title: node.title,
      content: [],
      createdBy: p.ownerIds[0],
      lastEditedBy: p.ownerIds[0],
      lastEditedAt: now,
      visibility: CanvasVisibility.PRIVATE,
      isTemplate: false,
      isCollaborative: true,
      docType: DocType.Canvas,
      workspaceId: t.workspaceId,
      connectId,
      projectId: p.projectId,
      channelId: p.channelId,
      folderId,
      metadata: {
        notionImport: {
          key: node.key, path: node.relPath, kind: node.kind, access: 'private',
          ...(p.placed ? { placedBy: p.ownerIds[0] } : {}),
        },
      },
    },
    t.workspaceId,
    connectId,
  );
  await ensureOwners(canvasId, p.ownerIds, t.workspaceId);
  await ensureOwners(canvasId, p.editorIds, t.workspaceId, CanvasRole.EDITOR);
  await ensureOwners(canvasId, p.commenterIds, t.workspaceId, CanvasRole.COMMENTER);
  await ensureOwners(canvasId, p.viewerIds, t.workspaceId, CanvasRole.VIEWER);
  return { id: canvasId, created: true };
}

/** Moves an existing canvas to where its owner placed it in Organise; who can open it doesn't change. Returns whether it moved. */
async function placeExisting(existing: { id: string }, folderId: string | null, p: Placement): Promise<boolean> {
  const canvas = await db.canvas.findUnique({ where: { id: existing.id }, select: { channelId: true, folderId: true, metadata: true } });
  if (canvas?.channelId === p.channelId && canvas?.folderId === folderId) return false;
  const meta = (canvas?.metadata ?? {}) as { notionImport?: StoredNotionMeta } & Record<string, unknown>;
  await db.canvas.update({
    where: { id: existing.id },
    data: {
      channelId: p.channelId,
      projectId: p.projectId,
      folderId,
      createdBy: p.ownerIds[0],
      metadata: toJsonSafeValue({ ...meta, notionImport: { ...meta.notionImport, placedBy: p.ownerIds[0] } }) as unknown as Prisma.InputJsonValue,
    },
  });
  return true;
}

/** A folder in a channel by name — the one already there, or a new one the importer creates. */
async function channelFolder(
  channel: { id: string; projectId: string },
  name: string,
  userId: string,
  workspaceId: string,
  summary: NotionImportSummary,
): Promise<string> {
  const existing = await db.canvasFolder.findFirst({ where: { projectId: channel.projectId, channelId: channel.id, name }, select: { id: true } });
  if (existing) return existing.id;
  const folder = await db.canvasFolder.create({
    data: { id: uuidv4(), projectId: channel.projectId, channelId: channel.id, name, createdBy: userId, workspaceId },
    select: { id: true },
  });
  summary.folders++;
  return folder.id;
}

async function ensureOwners(canvasId: string, userIds: string[], workspaceId: string, role: CanvasRole = CanvasRole.OWNER): Promise<void> {
  const connectId = await resolveCanvasConnectId(db, canvasId);
  await db.canvasParticipant.createMany({
    data: uniqueIds(userIds).map(userId => ({
      id: uuidv4(),
      canvasId,
      userId,
      role,
      joinedAt: new Date(),
      updatedAt: new Date(),
      workspaceId,
      ...(connectId ? { canvasConnectId: connectId } : {}),
    })),
    skipDuplicates: true,
  });
  if (role === CanvasRole.OWNER && userIds.length) {
    await db.canvasParticipant.updateMany({
      where: { canvasId, userId: { in: uniqueIds(userIds) }, role: { not: CanvasRole.OWNER } },
      data: { role: CanvasRole.OWNER },
    });
  }
}

async function uploadAttachment(absPath: string, canvasId: string, t: NotionImportTarget, summary: NotionImportSummary): Promise<string> {
  const filename = path.basename(absPath);
  const buffer = await fs.readFile(absPath);
  const contentHash = sha(buffer);
  // Dedup by content, not name — two different images can share a file name.
  const existing = await db.messageAttachment.findFirst({
    where: { entityId: canvasId, metadata: { path: ['contentHash'], equals: contentHash } },
    select: { id: true },
  });
  if (existing) return existing.id;

  const contentType = mime.getType(filename) ?? 'application/octet-stream';
  const uploaded = await getStorageService().uploadFile(buffer, {
    filename,
    contentType,
    scopeType: 'CANVAS',
    scopeId: canvasId,
    metadata: { originalName: filename, uploadedAt: new Date().toISOString() },
  });
  const record = await db.messageAttachment.create({
    data: {
      entityId: canvasId,
      entityType: AttachmentEntityType.CANVAS,
      conversationId: `canvas_${canvasId}`,
      originalFilename: filename,
      size: uploaded.size,
      mimetype: contentType,
      url: uploaded.path,
      uploadedByUserId: t.userId,
      createdBy: t.userId,
      storageProvider: config.fileStorage.provider,
      workspaceId: t.workspaceId,
      metadata: { type: 'notion_canvas_attachment', contentHash },
    },
    select: { id: true },
  });
  summary.attachments++;
  return record.id;
}

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------
function cleanTitle(base: string): string {
  return base.replace(NOTION_ID, '').trim() || 'Untitled';
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(v => v !== '')) rows.push(row);
  return rows;
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

/** In-app path of a canvas — used for links inside canvas content so they open in place, on any host. */
const canvasPath = (canvasId: string, workspaceId: string): string => `/${encodeURIComponent(workspaceId)}/chat/canvas/${canvasId}`;
const uniqueIds = (ids: Array<string | undefined | null>): string[] => [...new Set(ids.filter((v): v is string => Boolean(v)))];
const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const sha = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** Text in a Markdown label or heading: escape what would end or restyle it. */
const mdText = (s: string) => s.replace(/[\\`*_~[\]<>]/g, '\\$&');
