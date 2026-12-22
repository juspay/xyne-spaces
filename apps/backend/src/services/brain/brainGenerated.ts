/**
 * A Brain page's generated sections (Tracks, Logbook, Timeline, Open work, Meetings with …), built when
 * the page is opened, never stored (decided 2026-12-22). Storing them cost two thirds of a build's Vespa writes,
 * and their "as of", "stale" and "overdue" went out of date until the next change of the Brain.
 *
 * They come from the person's brain_pages rows alone: no file is read. Other pages' titles and
 * one-liners and the tasks' text are sealed there, so the block is built with `{{v:N}}` placeholders and filled in
 * behind encryption (the brainGenerated template); this process never reads them.
 */
import { generatedFor, type BrainOwner, type Page, type Task, type TaskState } from '@xyne/brain-core';
import { brainGeneratedTemplate, UnreadableString } from '@xyne/spec';
import type { BrainPage } from '@prisma/client';
import { db } from '@/database/client';
import { composeBatch } from '@/services/encryption/unreadableBuilder';

/** What generatedFor needs of a row. */
const ROW_FIELDS = {
  pageId: true,
  slug: true,
  type: true,
  kind: true,
  date: true,
  partOf: true,
  affects: true,
  causedBy: true,
  supersedes: true,
  participants: true,
  title: true,
  oneLiner: true,
  taskText: true,
  state: true,
  owner: true,
  taskFor: true,
  aliases: true,
  pageUpdatedAt: true,
  due: true,
  ticket: true,
  createdFrom: true,
  firstSourceId: true,
  lastDate: true,
} as const;

type SealedField = 'title' | 'oneLiner' | 'taskText';
/** A row as `db` reads it: the sealed columns are boxed. */
export type BrainPageRow = Omit<Pick<BrainPage, keyof typeof ROW_FIELDS>, SealedField> & Record<SealedField, UnreadableString | null>;

/** Puts a sealed value in a block as a `{{v:N}}` placeholder. */
type Token = (value: UnreadableString) => string;

/** Plain text in a block must never read as a placeholder. */
const plainText = (text: string | null): string => (text ?? '').replace(/\{\{/g, '{ {');

/** A page from its row. One whose title isn't known yet (only its name is indexed) shows its slug. */
function rowToPage(row: BrainPageRow, token: Token): Page {
  return {
    slug: row.slug,
    title: row.title ? token(row.title) : row.slug,
    type: row.type as Page['type'],
    kind: row.kind,
    aliases: (row.aliases ?? []).map(plainText),
    oneLiner: row.oneLiner ? token(row.oneLiner) : '',
    identifiers: [],
    status: '',
    updatedAt: row.pageUpdatedAt ?? '',
    partOf: row.partOf ?? '',
    owner: plainText(row.owner),
    url: '',
    date: row.date ?? '',
    affects: row.affects,
    participants: (row.participants ?? []).map(plainText),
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
    taskId: row.slug,
    task: row.taskText ? token(row.taskText) : '',
    owner: plainText(row.owner),
    for: plainText(row.taskFor),
    due: row.due ?? '',
    state,
    track: row.partOf ?? '',
    ticket: plainText(row.ticket),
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
 * `rows`: every row of the person's Brain.
 */
export function generatedBlocks(
  rows: BrainPageRow[],
  docIds: string[],
  owner: BrainOwner | undefined,
  asOf?: string,
): Map<string, { block: string; values: UnreadableString[] }> {
  const values: UnreadableString[] = [];
  const token: Token = (value) => `{{v:${values.push(value) - 1}}}`;
  const pageRows = rows.filter((row) => row.type !== 'task');
  const pages = new Map(pageRows.map((row) => [row.slug, rowToPage(row, token)]));
  const tasks = rows.filter((row) => row.type === 'task').map((row) => rowToTask(row, token));

  const wanted = new Set(docIds);
  const blocks = new Map<string, { block: string; values: UnreadableString[] }>();
  for (const row of pageRows) {
    if (!wanted.has(row.pageId)) continue;
    const block = generatedFor(pages.get(row.slug)!, pages, asOf, { owner, tasks });
    if (block) blocks.set(row.pageId, localize(block, values));
  }
  return blocks;
}

/** The Brain's owner, by name, for "Meetings with <owner>"; undefined when the name can't be read here (sealed). */
async function brainOwnerOf(userId: string): Promise<BrainOwner | undefined> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { name: true } }).catch(() => null);
  const name = typeof user?.name === 'string' ? user.name.trim() : '';
  return name ? { name, aliases: [] } : undefined;
}

/**
 * The generated sections of these pages of the person's own Brain, by docId, sealed as composed. Pages
 * without any, and docIds that aren't in this Brain, are left out. One row read and one compose call for all of them.
 */
export async function generatedSectionsOf(owner: { userId: string; workspaceId: string }, docIds: string[]): Promise<Map<string, UnreadableString>> {
  const out = new Map<string, UnreadableString>();
  if (docIds.length === 0) return out;
  const [rows, brainOwner] = await Promise.all([
    db.brainPage.findMany({ where: { ownerUserId: owner.userId, workspaceId: owner.workspaceId }, select: ROW_FIELDS, orderBy: { slug: 'asc' } }),
    brainOwnerOf(owner.userId),
  ]);
  const blocks = [...generatedBlocks(rows as BrainPageRow[], docIds, brainOwner)];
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
