/**
 * A Brain page's generated sections (Tracks, Logbook, Timeline, Open work, Meetings with …), built when
 * the page is opened, never stored (decided 2026-12-22). Storing them cost two thirds of a build's Vespa writes,
 * and their "as of", "stale" and "overdue" went out of date until the next change of the Brain.
 *
 * They come from the person's brain_pages rows alone, and only the ones each page needs (brainRelated.ts): no file is read. Other pages' titles and
 * names (slugs) and one-liners, the tasks' text and people's names are sealed there (people are matched by their keys, brainPersonKeys.ts), so the block is built with `{{v:N}}` placeholders and filled in
 * behind encryption (the brainGenerated template); this process never reads them.
 */
import { generatedFor, type BrainOwner, type Page, type Task, type TaskState } from '@xyne/brain-core';
import { brainGeneratedTemplate, derive, UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { deriveFactsFor } from '@/services/encryption/facts';
import { composeBatch } from '@/services/encryption/unreadableBuilder';
import { personKeyOf } from './brainPersonKeys';
import { relatedRows, ROW_FIELDS, type BrainPageRow } from './brainRelated';

export type { BrainPageRow };

/** Puts a sealed value in a block as a `{{v:N}}` placeholder. */
type Token = (value: UnreadableString) => string;

/** Plain text in a block must never read as a placeholder. */
const plainText = (text: string | null): string => (text ?? '').replace(/\{\{/g, '{ {');

/** A page from its row, known here by its id; a link to it names it by its sealed slug, which also stands for a missing title. */
function rowToPage(row: BrainPageRow, token: Token): Page {
  const linkName = row.pageSlug ? token(row.pageSlug) : row.pageId;
  return {
    slug: row.pageId,
    linkName,
    title: row.title ? token(row.title) : linkName,
    type: row.type as Page['type'],
    kind: row.kind,
    aliases: row.kind === 'person' ? row.personKeys : [],
    oneLiner: row.oneLiner ? token(row.oneLiner) : '',
    identifiers: [],
    status: '',
    updatedAt: row.pageUpdatedAt ?? '',
    partOf: row.partOf ?? '',
    owner: row.ownerLabel ? token(row.ownerLabel) : '',
    ownerKey: row.ownerKey ?? undefined,
    url: '',
    date: row.date ?? '',
    affects: row.affects,
    participants: row.type === 'event' ? row.personKeys : [],
    causedBy: row.causedBy,
    supersedes: row.supersedes,
    state: row.state ?? '',
    body: '',
    prose: '',
    links: {},
    footnotes: {},
    sourceIds: [],
    path: '',
    contentHash: '',
  };
}

/** A task from its row, its history reduced to the first and last dates. */
function rowToTask(row: BrainPageRow, token: Token): Task {
  const state = (row.state ?? 'requested') as TaskState;
  const first = { date: row.date ?? '', state, note: '', sourceId: row.firstSourceId ?? '' };
  const last = row.lastDate && row.lastDate !== row.date ? [{ date: row.lastDate, state, note: '', sourceId: '' }] : [];
  return {
    taskId: row.pageId,
    task: row.taskText ? token(row.taskText) : '',
    owner: row.ownerLabel ? token(row.ownerLabel) : '',
    ownerKey: row.ownerKey ?? '',
    for: row.taskForLabel ? token(row.taskForLabel) : '',
    forKey: row.taskForKey ?? '',
    due: row.due ?? '',
    state,
    track: row.partOf ?? '',
    ticket: row.ticketKey ? token(row.ticketKey) : '',
    createdFrom: row.createdFrom ?? '',
    updatedAt: row.pageUpdatedAt ?? '',
    history: [first, ...last],
  };
}

/** `block` with its placeholders renumbered from 0, and the values they name, in that order. */
function localize(block: string, values: UnreadableString[]): { block: string; values: UnreadableString[] } {
  const used: UnreadableString[] = [];
  const local = new Map<string, number>();
  const renumbered = block.replace(/\{\{v:(\d+)\}\}/g, (_match, index: string) => {
    if (!local.has(index)) {
      local.set(index, used.length);
      used.push(values[Number(index)]!);
    }
    return `{{v:${local.get(index)}}}`;
  });
  return { block: renumbered, values: used };
}

/**
 * The blocks of the pages in `docIds` that have any, by docId, with placeholders for sealed text.
 * `rows`: at least every row that bears on them (relatedRows); `cut`: older events were left out.
 */
export function generatedBlocks(
  rows: BrainPageRow[],
  docIds: string[],
  owner: BrainOwner | undefined,
  asOf?: string,
  cut = false,
): Map<string, { block: string; values: UnreadableString[] }> {
  const values: UnreadableString[] = [];
  const token: Token = (value) => `{{v:${values.push(value) - 1}}}`;
  const pageRows = rows.filter((row) => row.type !== 'task');
  const pages = new Map(pageRows.map((row) => [row.pageId, rowToPage(row, token)]));
  const tasks = rows.filter((row) => row.type === 'task').map((row) => rowToTask(row, token));

  const people = new Map([...pages.values()].filter((page) => page.kind === 'person').flatMap((page) => page.aliases.map((key) => [key, page] as const)));

  const shownOwner = owner && { ...owner, name: plainText(owner.name) };

  const wanted = new Set(docIds);
  const blocks = new Map<string, { block: string; values: UnreadableString[] }>();
  for (const row of pageRows) {
    if (!wanted.has(row.pageId)) continue;
    const block = generatedFor(pages.get(row.pageId)!, pages, asOf, { owner: shownOwner, tasks, cut, personOf: (key) => people.get(key) });
    if (block) blocks.set(row.pageId, localize(block, values));
  }
  return blocks;
}

/** The Brain's owner, by name, for "Meetings with <owner>", with their person key as the other name they are matched by; undefined when the name can't be read here (sealed). */
async function brainOwnerOf(owner: { userId: string; workspaceId: string }): Promise<BrainOwner | undefined> {
  const user = await db.user.findUnique({ where: { id: owner.userId }, select: { name: true } }).catch(() => null);
  const name = typeof user?.name === 'string' ? user.name.trim() : '';
  if (!name) return undefined;
  const [facts] = await deriveFactsFor('users', ['name'], [{ name }], { name: { nameDigests: derive.nameDigests } }, owner.workspaceId);
  const digest = facts?.name?.nameDigests?.[0];
  return digest ? { name, aliases: [personKeyOf(owner.userId, digest)] } : undefined;
}

/** Each page's block and the sealed values it names, by docId, from the rows that page needs. */
export async function sectionBlocksOf(
  owner: { userId: string; workspaceId: string },
  docIds: string[],
  asOf?: string,
): Promise<Map<string, { block: string; values: UnreadableString[] }>> {
  const [pages, brainOwner] = await Promise.all([
    db.brainPage.findMany({
      where: { ownerUserId: owner.userId, workspaceId: owner.workspaceId, pageId: { in: docIds }, type: { not: 'task' } },
      select: ROW_FIELDS,
    }),
    brainOwnerOf(owner),
  ]);
  const blocks = await Promise.all(
    (pages as BrainPageRow[]).map(async (page) => {
      const { rows, cut } = await relatedRows(owner, page, brainOwner);
      return [...generatedBlocks(rows, [page.pageId], brainOwner, asOf, cut)];
    }),
  );
  return new Map(blocks.flat());
}

/**
 * The generated sections of these pages of the person's own Brain, by docId, sealed as composed. Pages
 * without any, and docIds that aren't in this Brain, are left out. One compose call for all of them.
 */
export async function generatedSectionsOf(owner: { userId: string; workspaceId: string }, docIds: string[]): Promise<Map<string, UnreadableString>> {
  const out = new Map<string, UnreadableString>();
  if (docIds.length === 0) return out;
  const blocks = [...(await sectionBlocksOf(owner, docIds))];
  const composed = await composeBatch(
    blocks.map(([, { block, values }]) => ({ template: brainGeneratedTemplate, inputs: { block, values } })),
    { workspaceId: owner.workspaceId },
  );
  blocks.forEach(([docId], index) => {
    const result = composed[index];
    if (result && !result.unchanged) out.set(docId, result.value);
  });
  return out;
}
