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
 * A top-level page starts where it is now (Canvases if it's new). Sub-pages always go wherever their
 * top-level page goes, so they start with its destination.
 */
export function initialDestinations(pages: NotionPageItem[]): Destinations {
  const byKey = new Map(pages.map(p => [p.key, p]));
  return Object.fromEntries(
    pages.map(p => {
      const root = byKey.get(rootOf(pages, p.key)) ?? p;
      return [p.key, currentDestination(root)];
    }),
  );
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
