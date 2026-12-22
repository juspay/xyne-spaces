/**
 * The brain_pages row of a wiki page or a task. Written twice with the same values: by the write itself
 * (writePage, writeTask), so links and generated sections are right as soon as it is saved, and by the
 * file job (brainIndexer.ts), which reads them from the stored file, so the file stays the source of truth.
 */
import type { Prisma } from '@prisma/client';
import { pageDocId, type BrainPageFields, type BrainTaskFields } from '@xyne/brain-core';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { nameColumns, personKeyOf, personKeyOfName, type SealedName } from './brainPersonKeys';

export async function savePageRow(args: {
  ownerId: string;
  workspaceId: string;
  fileId: string;
  /** The file version these fields were read from. */
  fileVersion: number;
  slug: string;
  type: string;
  fields: BrainPageFields;
  /** Digests of an event's participants, or of a person's other names. */
  people: string[];
  owner: SealedName;
  /** Workspace ciphertext, stored as it is. */
  title: UnreadableString | null;
  oneLiner: UnreadableString | null;
}): Promise<{ pageId: string }> {
  const { ownerId, slug, fields } = args;
  const pageId = pageDocId(ownerId, slug);
  const owner = nameColumns(ownerId, args.owner);
  // A person's own names: their page's name, which is readable, and the sealed other ones.
  const own = fields.kind === 'person' ? personKeyOfName(ownerId, slug) : null;
  const row = {
    workspaceId: args.workspaceId,
    pageId,
    fileId: args.fileId,
    fileVersion: args.fileVersion,
    type: args.type,
    kind: fields.kind,
    date: fields.date || null,
    partOf: fields.partOf || null,
    affects: fields.affects,
    causedBy: fields.causedBy,
    supersedes: fields.supersedes,
    links: fields.links,
    sourceIds: fields.sourceIds,
    personKeys: [...new Set([...(own ? [own] : []), ...args.people.map((digest) => personKeyOf(ownerId, digest))])],
    title: args.title,
    oneLiner: args.oneLiner,
    state: fields.state || null,
    owner: owner.name,
    ownerKey: owner.key,
    pageUpdatedAt: fields.updatedAt || null,
  };
  await saveRow(ownerId, slug, row);
  return { pageId };
}

type SealedColumn = 'title' | 'oneLiner' | 'taskText' | 'owner' | 'taskFor';
/** A row's columns; the sealed ones are boxed, as `db` takes them. */
type RowData = Omit<Prisma.BrainPageUncheckedCreateInput, 'ownerUserId' | 'slug' | SealedColumn> & { fileId: string; fileVersion: number } & Partial<
    Record<SealedColumn, UnreadableString | null>
  >;

/**
 * Write a file's row, unless the row already has a newer version of that file: the write and the file jobs
 * run apart, so an older one can come last.
 */
async function saveRow(ownerUserId: string, slug: string, row: RowData): Promise<void> {
  const update = () =>
    db.brainPage.updateMany({
      where: { ownerUserId, slug, OR: [{ fileId: { not: row.fileId } }, { fileVersion: { lte: row.fileVersion } }] },
      data: row,
    });
  if ((await update()).count > 0) return;
  const newer = await db.brainPage.findUnique({ where: { ownerUserId_slug: { ownerUserId, slug } }, select: { id: true } });
  if (newer) return;
  try {
    await db.brainPage.create({ data: { ownerUserId, slug, ...row } });
  } catch (err) {
    // Written by another one just now: the same rule decides.
    if ((err as { code?: string }).code !== 'P2002') throw err;
    await update();
  }
}

export async function saveTaskRow(args: {
  ownerId: string;
  workspaceId: string;
  fileId: string;
  /** The file version these fields were read from. */
  fileVersion: number;
  taskId: string;
  fields: BrainTaskFields;
  owner: SealedName;
  for: SealedName;
  /** Workspace ciphertext, stored as it is. */
  taskText: UnreadableString | null;
}): Promise<{ pageId: string }> {
  const { ownerId, taskId, fields } = args;
  const pageId = pageDocId(ownerId, taskId);
  const owner = nameColumns(ownerId, args.owner);
  const taskFor = nameColumns(ownerId, args.for);
  const row = {
    workspaceId: args.workspaceId,
    pageId,
    fileId: args.fileId,
    fileVersion: args.fileVersion,
    type: 'task',
    kind: 'task',
    date: fields.firstDate || fields.updatedAt || null,
    partOf: fields.track || null,
    affects: [],
    causedBy: [],
    supersedes: [],
    links: [],
    sourceIds: fields.sourceIds,
    personKeys: [...new Set([owner.key, taskFor.key].filter((key): key is string => key !== null))],
    taskText: args.taskText,
    state: fields.state || null,
    owner: owner.name,
    ownerKey: owner.key,
    taskFor: taskFor.name,
    taskForKey: taskFor.key,
    pageUpdatedAt: fields.updatedAt || null,
    due: fields.due || null,
    ticket: fields.ticket || null,
    createdFrom: fields.createdFrom || null,
    firstSourceId: fields.firstSourceId || null,
    lastDate: fields.lastDate || null,
  };
  await saveRow(ownerId, taskId, row);
  return { pageId };
}
