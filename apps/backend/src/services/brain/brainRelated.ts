/**
 * The brain_pages rows one page's generated sections are built from (brainGenerated.ts), and only those: a
 * Brain can hold lakhs of rows, and a page needs a handful. Each query is answered by an index that starts with
 * the person's id:
 *
 *   partOf                    → its tasks, parts and tickets; a product's tracks, level by level
 *   affects                   → its events
 *   causedBy, supersedes      → what an event led to, and what replaced it
 *   personKeys                → a person's events and tasks; the page of a person a table shows
 *   type, date                → any of the event lists, when so many match that the newest are found first
 *
 * What it returns gives the same sections as every row of the Brain would. Only past MAX_EVENTS is anything
 * left out: the newest are kept, and `cut` says that older ones exist.
 */
import type { BrainPage, Prisma } from '@prisma/client';
import { OPEN_TASK_STATES, type BrainOwner } from '@xyne/brain-core';
import pLimit from 'p-limit';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';

/** What generatedFor needs of a row. */
export const ROW_FIELDS = {
  pageId: true,
  slug: true,
  type: true,
  kind: true,
  date: true,
  partOf: true,
  affects: true,
  causedBy: true,
  supersedes: true,
  personKeys: true,
  title: true,
  oneLiner: true,
  taskText: true,
  state: true,
  owner: true,
  ownerKey: true,
  taskFor: true,
  taskForKey: true,
  pageUpdatedAt: true,
  due: true,
  ticket: true,
  createdFrom: true,
  firstSourceId: true,
  lastDate: true,
} as const;

type SealedField = 'title' | 'oneLiner' | 'taskText' | 'owner' | 'taskFor';
/** A row as `db` reads it: the sealed columns are boxed. */
export type BrainPageRow = Omit<Pick<BrainPage, keyof typeof ROW_FIELDS>, SealedField> & Record<SealedField, UnreadableString | null>;

/** The most events (newest first), and the most rows under one page, a page is built from. */
export const MAX_EVENTS = 1000;
const MAX_CHILDREN = 1000;
/** A Tracks table lists at most this many (TRACKS_LIMIT in @xyne/brain-core derive.ts); only these need their own reads. */
const MAX_TRACKS = 50;
const MAX_TREE = 5000;
/** Meetings listed on a person's page (LIST_LIMIT there). */
const MEETINGS_SHOWN = 30;
/** Older status events read for a track at a time, to find its latest one that nothing replaced. */
const STATUS_READ = 5;

const OPEN_STATES = [...OPEN_TASK_STATES];
/** Listed on a track, not as tracks of a product. */
const NOT_TRACKS = ['ticket', 'document'];

interface Owner {
  userId: string;
  workspaceId: string;
}

export interface RelatedRows {
  rows: BrainPageRow[];
  /** More events are about this page than were read. */
  cut: boolean;
}

/** The rows `page`'s generated sections need, itself included. `brainOwner.aliases`: the owner's person keys. */
export async function relatedRows(owner: Owner, page: BrainPageRow, brainOwner: BrainOwner | undefined): Promise<RelatedRows> {
  const mine = { ownerUserId: owner.userId, workspaceId: owner.workspaceId };
  const read = async (where: Prisma.BrainPageWhereInput, rest: { orderBy?: Prisma.BrainPageOrderByWithRelationInput[]; take?: number } = {}) =>
    (await db.brainPage.findMany({ where: { ...mine, ...where }, select: ROW_FIELDS, ...rest })) as BrainPageRow[];
  /** Events, newest first, at most MAX_EVENTS. */
  const events = (where: Prisma.BrainPageWhereInput, take = MAX_EVENTS + 1) => read({ type: 'event', ...where }, { orderBy: [{ date: 'desc' }, { slug: 'desc' }], take });
  /** The pages these slugs name (a track, a task's track), for their titles. */
  const named = (slugs: readonly (string | null | undefined)[]) => {
    const wanted = [...new Set(slugs.filter((slug): slug is string => !!slug))];
    return wanted.length > 0 ? read({ slug: { in: wanted }, type: { not: 'task' } }) : Promise.resolve([]);
  };
  /** The person pages of these keys (a track's owner, an event's first participant), for their titles. */
  const peopleBy = (keys: readonly (string | null | undefined)[]) => {
    const wanted = [...new Set(keys.filter((key): key is string => !!key))];
    return wanted.length > 0 ? read({ type: 'thing', kind: 'person', personKeys: { hasSome: wanted } }) : Promise.resolve([]);
  };
  const result = (cut: boolean, ...groups: BrainPageRow[][]): RelatedRows => {
    const bySlug = new Map([page, ...groups.flat()].map((row) => [row.slug, row]));
    // In slug order, as the sections' lists without another order are.
    return { rows: [...bySlug.values()].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)), cut };
  };

  if (page.type === 'event') {
    const [ledTo, replacedBy] = await Promise.all([events({ causedBy: { has: page.slug } }), events({ supersedes: { has: page.slug } })]);
    return result(ledTo.length > MAX_EVENTS || replacedBy.length > MAX_EVENTS, ledTo, replacedBy);
  }

  if (page.kind === 'person') {
    const names = page.personKeys;
    const [theirs, tasks] = await Promise.all([
      events({ OR: [{ personKeys: { hasSome: names } }, { affects: { has: page.slug } }] }),
      read({ type: 'task', state: { in: OPEN_STATES }, personKeys: { hasSome: names } }, { orderBy: [{ pageUpdatedAt: 'desc' }], take: MAX_CHILDREN }),
    ]);
    // "decided:" under each meeting listed: the newest ones they and the Brain's owner were both in.
    const isIn = (event: BrainPageRow, keys: string[]) => event.personKeys.some((key) => keys.includes(key));
    const ownerNames = brainOwner?.aliases ?? [];
    const meetings = theirs
      .filter((event) => event.kind === 'meeting' && isIn(event, names) && isIn(event, ownerNames))
      .slice(0, MEETINGS_SHOWN)
      .map((event) => event.slug);
    const [decisions, tracks] = await Promise.all([
      meetings.length > 0 ? read({ type: 'event', kind: 'decision', causedBy: { hasSome: meetings } }) : [],
      named(tasks.map((task) => task.partOf)),
    ]);
    return result(theirs.length > MAX_EVENTS, theirs, tasks, decisions, tracks);
  }

  if (page.kind !== 'product' && page.kind !== 'project') {
    const [children, about] = await Promise.all([
      read({ partOf: page.slug }, { orderBy: [{ pageUpdatedAt: 'desc' }], take: MAX_CHILDREN }),
      events({ affects: { has: page.slug } }),
    ]);
    return result(about.length > MAX_EVENTS, children, about);
  }

  // A product or project: its tracks, everything under them, and the events about any of it.
  const tree = await thingsUnder(mine, page.slug);
  const isTrack = (row: BrainPageRow) => row.partOf === page.slug && !NOT_TRACKS.includes(row.kind);
  // As the Tracks table picks them (derive.ts): the ones worked on last.
  const shown = tree
    .filter(isTrack)
    .sort((a, b) => (b.pageUpdatedAt ?? '').localeCompare(a.pageUpdatedAt ?? '') || a.slug.localeCompare(b.slug))
    .slice(0, MAX_TRACKS);
  const about = await events({ affects: { hasSome: [page.slug, ...tree.map((row) => row.slug)] } });
  const cut = about.length > MAX_EVENTS;
  const own = await trackEvents(read, shown, tree, about, cut);
  const [titles, people] = await Promise.all([
    named(shown.map((track) => track.slug)),
    peopleBy([...shown, ...about, ...own].map((row) => row.ownerKey)),
  ]);
  return result(cut, tree, about, own, titles, people);
}

/** Every thing below `root` in the partOf tree, by its links and dates (its title is read for the tracks alone). */
async function thingsUnder(mine: { ownerUserId: string; workspaceId: string }, root: string): Promise<BrainPageRow[]> {
  const seen = new Set([root]);
  const out: BrainPageRow[] = [];
  let level = [root];
  while (level.length > 0 && out.length < MAX_TREE) {
    const rows = await db.brainPage.findMany({
      where: { ...mine, type: 'thing', partOf: { in: level } },
      select: { ...ROW_FIELDS, title: false, oneLiner: false, taskText: false, taskFor: false },
      orderBy: [{ pageUpdatedAt: 'desc' }],
      take: MAX_TREE - out.length,
    });
    const next = rows.filter((row) => !seen.has(row.slug));
    for (const row of next) seen.add(row.slug);
    out.push(...next.map((row) => ({ ...row, title: null, oneLiner: null, taskText: null, taskFor: null }) as BrainPageRow));
    level = next.map((row) => row.slug);
  }
  return out;
}

type Read = (where: Prisma.BrainPageWhereInput, rest?: { orderBy?: Prisma.BrainPageOrderByWithRelationInput[]; take?: number }) => Promise<BrainPageRow[]>;
const NEWEST: Prisma.BrainPageOrderByWithRelationInput[] = [{ date: 'desc' }, { slug: 'desc' }];
const OLDEST: Prisma.BrainPageOrderByWithRelationInput[] = [{ date: 'asc' }, { slug: 'asc' }];

/** Events older than `event`, in the order of NEWEST. */
const olderThan = (event: BrainPageRow): Prisma.BrainPageWhereInput => ({
  OR: [{ date: { lt: event.date ?? '' } }, { date: event.date, slug: { lt: event.slug } }],
});

/**
 * What the Tracks table needs beyond `about` (the newest events about anything under the product): the events
 * that replaced a track's latest status, whatever they are about; and when older events were left out (`cut`),
 * for each track its last event, its latest status that nothing replaced or, without one, its first event
 * (it is "active" since that).
 */
async function trackEvents(read: Read, shown: BrainPageRow[], tree: BrainPageRow[], about: BrainPageRow[], cut: boolean): Promise<BrainPageRow[]> {
  const children = new Map<string, string[]>();
  for (const row of tree) if (row.partOf) children.set(row.partOf, [...(children.get(row.partOf) ?? []), row.slug]);
  const under = (slug: string): string[] => {
    const all = new Set([slug]);
    for (const at of all) for (const child of children.get(at) ?? []) all.add(child);
    return [...all];
  };
  /** The events about each page, newest first, as `events` is. */
  const byPage = (events: BrainPageRow[]): Map<string, BrainPageRow[]> => {
    const out = new Map<string, BrainPageRow[]>();
    for (const event of events) for (const slug of event.affects) out.set(slug, [...(out.get(slug) ?? []), event]);
    return out;
  };
  const statusesOf = byPage(about.filter((event) => event.kind === 'status'));

  const limit = pLimit(8);
  const found: BrainPageRow[] = [];
  if (cut) {
    const eventsOf = byPage(about);
    const quiet = shown.map((track) => under(track.slug)).filter((slugs) => !slugs.some((slug) => eventsOf.has(slug)));
    await Promise.all(
      quiet.map((slugs) => limit(async () => found.push(...(await read({ type: 'event', affects: { hasSome: slugs } }, { orderBy: NEWEST, take: 1 }))))),
    );
  }

  // Each track's statuses, newest first, until one that nothing replaced: usually the first, so usually one read.
  let trying = shown.map((track) => ({ track, list: statusesOf.get(track.slug) ?? [], at: 0 }));
  while (trying.length > 0) {
    // 1. Past the ones already read: the next older ones, or none are left.
    if (cut) {
      await Promise.all(
        trying
          .filter(({ list, at }) => at >= list.length)
          .map((entry) =>
            limit(async () => {
              const about = { type: 'event', affects: { has: entry.track.slug } };
              const last = entry.list.at(-1);
              const older = await read({ ...about, kind: 'status', ...(last ? olderThan(last) : {}) }, { orderBy: NEWEST, take: STATUS_READ });
              entry.list = [...entry.list, ...older];
              found.push(...(older.length > 0 ? older : await read(about, { orderBy: OLDEST, take: 1 })));
            }),
          ),
      );
    }
    trying = trying.filter(({ list, at }) => at < list.length);
    if (trying.length === 0) break;

    // 2. Those whose status was replaced try their next one.
    const replacing = await read({ type: 'event', supersedes: { hasSome: [...new Set(trying.map(({ list, at }) => list[at]!.slug))] } });
    found.push(...replacing);
    const replaced = new Set(replacing.flatMap((event) => event.supersedes));
    trying = trying.filter(({ list, at }) => replaced.has(list[at]!.slug)).map((entry) => ({ ...entry, at: entry.at + 1 }));
  }
  return found;
}
