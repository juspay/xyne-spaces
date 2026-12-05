import type { NotionChannel, NotionPageItem, NotionPlacement } from '../../api/notionMigrationApi';
import type { Destination, Destinations } from './NotionOrganisePage.types';

export const CANVASES = 'Canvases';
export const CANVASES_HINT = 'Access as in Notion';

const nowhere: Destination = { channelId: null, folderId: null };

/** Where a page is now: its channel and folder if it's already in Spaces, otherwise Canvases. */
const currentDestination = (p: NotionPageItem): Destination =>
  p.current?.channelId
    ? {
        channelId: p.current.channelId,
        folderId: p.current.folderId,
        ...(p.current.folderName ? { folderName: p.current.folderName } : {}),
      }
    : nowhere;

/**
 * A page already in Spaces starts where it is now. A new page starts where its parent goes (so a new
 * sub-page lands next to its parent), or in Canvases when it's top-level. Parents come first in `pages`.
 */
export function initialDestinations(pages: NotionPageItem[]): Destinations {
  const out: Destinations = {};
  for (const p of pages) {
    if (p.current) {
      out[p.key] = currentDestination(p);
      continue;
    }
    // A new page goes next to its parent — unless that parent sits outside its tree's channel (an old
    // split), then with the top-level page, so the tree stays in one channel.
    const parent = p.parentKey ? out[p.parentKey] : undefined;
    const root = out[rootOf(pages, p.key)];
    out[p.key] =
      parent && root && (parent.channelId ?? null) !== (root.channelId ?? null)
        ? root
        : (parent ?? nowhere);
  }
  return out;
}

/** Every page under `key`, at any depth. */
export function descendantsOf(pages: NotionPageItem[], key: string): string[] {
  const out: string[] = [];
  const walk = (parent: string): void =>
    pages
      .filter(p => p.parentKey === parent)
      .forEach(p => {
        out.push(p.key);
        walk(p.key);
      });
  walk(key);
  return out;
}

/** The top-level page a row belongs to. */
export function rootOf(pages: NotionPageItem[], key: string): string {
  const byKey = new Map(pages.map(p => [p.key, p]));
  let page = byKey.get(key);
  while (page?.parentKey && byKey.get(page.parentKey)) page = byKey.get(page.parentKey);
  return page?.key ?? key;
}

/**
 * Rows to show: top-level pages, plus everything under an expanded one. A search shows matching
 * pages with their top-level page (and opens it).
 */
export function visibleRows(
  pages: NotionPageItem[],
  expanded: Set<string>,
  query: string,
): NotionPageItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return pages.filter(p => !p.parentKey || expanded.has(rootOf(pages, p.key)));
  const hits = new Set(pages.filter(p => p.title.toLowerCase().includes(q)).map(p => p.key));
  const roots = new Set([...hits].map(k => rootOf(pages, k)));
  return pages.filter(p => (p.parentKey ? hits.has(p.key) : roots.has(p.key)));
}

export function channelLabel(
  channelId: string | null,
  channels: NotionChannel[],
  fallback?: string,
): string {
  if (!channelId) return CANVASES;
  const name = channels.find(c => c.id === channelId)?.name ?? fallback;
  return name ? `#${name}` : 'A channel you’re not in';
}

/** "Imports to" text for a row. */
export function destinationLabel(
  page: NotionPageItem,
  dest: Destination,
  channels: NotionChannel[],
): string {
  const fallback =
    dest.channelId === page.current?.channelId ? page.current?.channelName : undefined;
  const channel = channelLabel(dest.channelId, channels, fallback);
  if (!dest.channelId) return channel;
  const folder = dest.newFolder ?? dest.folderName;
  return folder ? `${channel}  ›  ${folder}` : channel;
}

/**
 * Only the pages the user created in Notion — the ones they can place. A page under someone else's
 * page hangs off its nearest own ancestor, or becomes top-level.
 */
export function ownPages(pages: NotionPageItem[]): NotionPageItem[] {
  const byKey = new Map(pages.map(p => [p.key, p]));
  const own = pages.filter(p => p.canPlace);
  const ownKeys = new Set(own.map(p => p.key));
  const depth = new Map<string, number>();
  return own.map(p => {
    let parent = p.parentKey ? byKey.get(p.parentKey) : undefined;
    while (parent && !ownKeys.has(parent.key))
      parent = parent.parentKey ? byKey.get(parent.parentKey) : undefined;
    const d = parent ? (depth.get(parent.key) ?? 0) + 1 : 0; // parents come first in the list
    depth.set(p.key, d);
    return { ...p, parentKey: parent?.key ?? null, depth: d };
  });
}

const sameDestination = (a: Destination, b: Destination): boolean =>
  a.channelId === b.channelId &&
  (a.channelId === null ||
    (a.folderId === b.folderId && (a.newFolder ?? '') === (b.newFolder ?? '')));

/** An existing page its owner is moving. */
export function isMoving(page: NotionPageItem, dest: Destination): boolean {
  if (!page.current) return false;
  return !sameDestination(currentDestination(page), dest);
}

/**
 * What Import sends: the user's own pages that are new or moved. A page already in Spaces that they
 * left alone isn't sent, so it stays where it is.
 */
export function placementsFor(
  pages: NotionPageItem[],
  dests: Destinations,
): Record<string, NotionPlacement> {
  const out: Record<string, NotionPlacement> = {};
  for (const page of pages) {
    const dest = dests[page.key] ?? nowhere;
    if (!page.canPlace || (page.current && !isMoving(page, dest))) continue;
    if (!dest.channelId) out[page.key] = { channelId: null };
    else if (dest.newFolder)
      out[page.key] = { channelId: dest.channelId, newFolder: dest.newFolder };
    else out[page.key] = { channelId: dest.channelId, folderId: dest.folderId };
  }
  return out;
}

/**
 * Sub-pages headed for a different channel than their parent page (including one going to Canvases
 * while its parent goes to a channel, or the other way round). Allowed, but worth a warning.
 */
export function channelSplitFromParent(pages: NotionPageItem[], dests: Destinations): Set<string> {
  const split = new Set<string>();
  for (const page of pages) {
    if (!page.parentKey) continue;
    const parent = dests[page.parentKey];
    const own = dests[page.key];
    if (parent && own && (own.channelId ?? null) !== (parent.channelId ?? null))
      split.add(page.key);
  }
  return split;
}

/**
 * Where the current selection may be moved. A page tree stays in one place: all of it in Canvases, or
 * all of it in one channel (folders may differ).
 * - free: only top-level pages (with or without pages under them) — anywhere; their trees follow.
 * - channel: sub-pages on their own — only folders (or the root) of their tree's channel.
 * - blocked: sub-pages whose tree is in Canvases, or sub-pages from trees in different channels.
 */
export type MoveScope =
  | { kind: 'free' }
  | { kind: 'channel'; channelId: string }
  | { kind: 'blocked'; reason: string };

export function moveScope(
  pages: NotionPageItem[],
  dests: Destinations,
  selected: ReadonlySet<string>,
): MoveScope {
  // Sub-pages picked without their top-level page: they must stay in that page's channel.
  const loose = [...selected].filter(key => {
    const root = rootOf(pages, key);
    return root !== key && !selected.has(root);
  });
  if (loose.length === 0) return { kind: 'free' };
  const channels = new Set([...selected].map(key => dests[rootOf(pages, key)]?.channelId ?? null));
  if (channels.size > 1) {
    return { kind: 'blocked', reason: 'Pick pages from one channel to move sub-pages' };
  }
  const [channelId] = [...channels];
  if (!channelId) {
    return { kind: 'blocked', reason: 'Sub-pages in Canvases stay with their top-level page' };
  }
  return { kind: 'channel', channelId };
}

/**
 * The pages a move to `dest` changes: the selection, plus every page under a selected top-level page
 * whose tree changes channel (or goes to/from Canvases) — a tree never splits across channels.
 */
export function pagesToMove(
  pages: NotionPageItem[],
  dests: Destinations,
  selected: ReadonlySet<string>,
  dest: Destination,
): string[] {
  const out = new Set(selected);
  for (const key of selected) {
    if (rootOf(pages, key) !== key) continue;
    const changesChannel = (dests[key]?.channelId ?? null) !== (dest.channelId ?? null);
    if (changesChannel) descendantsOf(pages, key).forEach(k => out.add(k));
  }
  return [...out];
}

/**
 * Pages this import would send (new or moved) to a channel the user isn't a member of — Import would
 * be refused for them, so Organise warns and blocks Import until they're moved. Pages that stay where
 * they already are aren't sent, so they don't count.
 */
export function notMemberDestinations(
  pages: NotionPageItem[],
  dests: Destinations,
  myChannelIds: ReadonlySet<string>,
): Set<string> {
  const blocked = new Set<string>();
  for (const [key, placement] of Object.entries(placementsFor(pages, dests))) {
    if (placement.channelId && !myChannelIds.has(placement.channelId)) blocked.add(key);
  }
  return blocked;
}
