/**
 * The brain_pages row of a wiki page or a task. Written twice with the same values: by the write itself
 * (writePage, writeTask), so links and generated sections are right as soon as it is saved, and by the
 * file job (brainIndexer.ts), which reads them from the stored file, so the file stays the source of truth.
 */
import type { Prisma } from '@prisma/client';
import { pageDocId, type BrainPageFields, type BrainTaskFields } from '@xyne/brain-core';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { nameKeys } from './brainRelated';

export async function savePageRow(args: {
  ownerId: string;
  workspaceId: string;
  fileId: string;
  /** The file version these fields were read from. */
  fileVersion: number;
  slug: string;
  type: string;
  fields: BrainPageFields;
  /** Workspace ciphertext, stored as it is. */
  title: UnreadableString | null;
  oneLiner: UnreadableString | null;
}): Promise<{ pageId: string }> {
  const { ownerId, slug, fields } = args;
  const pageId = pageDocId(ownerId, slug);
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
    participants: fields.participants,
    participantKeys: nameKeys(fields.participants),
    title: args.title,
    oneLiner: args.oneLiner,
    state: fields.state || null,
    owner: fields.owner || null,
    aliases: fields.aliases,
    pageUpdatedAt: fields.updatedAt || null,
  };
  await saveRow(ownerId, slug, row);
  return { pageId };
}

type SealedColumn = 'title' | 'oneLiner' | 'taskText';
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
  /** Workspace ciphertext, stored as it is. */
  taskText: UnreadableString | null;
}): Promise<{ pageId: string }> {
  const { ownerId, taskId, fields } = args;
  const pageId = pageDocId(ownerId, taskId);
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
    participants: [fields.owner, fields.for].filter(Boolean),
    participantKeys: nameKeys([fields.owner, fields.for]),
    taskText: args.taskText,
    state: fields.state || null,
    owner: fields.owner || null,
    taskFor: fields.for || null,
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
