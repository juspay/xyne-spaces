/**
 * The brain_pages row of a wiki page or a task. Written twice with the same values: by the write itself
 * (writePage, writeTask), so links and generated sections are right as soon as it is saved, and by the
 * file job (brainIndexer.ts), which reads them from the stored file, so the file stays the source of truth.
 */
import type { Prisma } from '@prisma/client';
import { pageDigest, type BrainPageFields, type BrainTaskFields } from '@xyne/brain-core';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { pageIdOf } from './brainPageIds';
import { nameColumns, personKeyOf, type SealedName } from './brainPersonKeys';

export async function savePageRow(args: {
  ownerId: string;
  workspaceId: string;
  fileId: string;
  /** The file version these fields were read from. */
  fileVersion: number;
  /** The page: its slug's digest, and the slug itself, workspace ciphertext. */
  digest: string;
  slug: UnreadableString | null;
  type: string;
  fields: BrainPageFields;
  /** Digests of an event's participants, or of a person's own names. */
  people: string[];
  owner: SealedName;
  /** Workspace ciphertext, stored as it is. */
  title: UnreadableString | null;
  oneLiner: UnreadableString | null;
}): Promise<{ pageId: string }> {
  const { ownerId, fields } = args;
  const idOf = (digest: string): string => pageIdOf(ownerId, digest);
  const pageId = idOf(args.digest);
  const owner = nameColumns(ownerId, args.owner);
  const row = {
    workspaceId: args.workspaceId,
    pageSlug: args.slug,
    fileId: args.fileId,
    fileVersion: args.fileVersion,
    type: args.type,
    kind: fields.kind,
    date: fields.date || null,
    partOf: fields.partOf ? idOf(fields.partOf) : null,
    affects: fields.affects.map(idOf),
    causedBy: fields.causedBy.map(idOf),
    supersedes: fields.supersedes.map(idOf),
    links: fields.links.map(idOf),
    sourceIds: fields.sourceIds,
    personKeys: [...new Set(args.people.map((digest) => personKeyOf(ownerId, digest)))],
    title: args.title,
    oneLiner: args.oneLiner,
    state: fields.state || null,
    ownerLabel: owner.name,
    ownerKey: owner.key,
    pageUpdatedAt: fields.updatedAt || null,
  };
  await saveRow(ownerId, pageId, row);
  return { pageId };
}

type SealedColumn = 'pageSlug' | 'title' | 'oneLiner' | 'taskText' | 'ownerLabel' | 'taskForLabel' | 'ticketKey';
/** A row's columns; the sealed ones are boxed, as `db` takes them. */
type RowData = Omit<Prisma.BrainPageUncheckedCreateInput, 'ownerUserId' | 'pageId' | SealedColumn> & { fileId: string; fileVersion: number } & Partial<
    Record<SealedColumn, UnreadableString | null>
  >;

/**
 * Write a file's row, unless the row already has a newer version of that file: the write and the file jobs
 * run apart, so an older one can come last.
 */
async function saveRow(ownerUserId: string, pageId: string, row: RowData): Promise<void> {
  const update = () =>
    db.brainPage.updateMany({
      where: { ownerUserId, pageId, OR: [{ fileId: { not: row.fileId } }, { fileVersion: { lte: row.fileVersion } }] },
      data: row,
    });
  if ((await update()).count > 0) return;
  const newer = await db.brainPage.findUnique({ where: { ownerUserId_pageId: { ownerUserId, pageId } }, select: { id: true } });
  if (newer) return;
  try {
    await db.brainPage.create({ data: { ownerUserId, pageId, ...row } });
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
  ticket: UnreadableString | null;
}): Promise<{ pageId: string }> {
  const { ownerId, taskId, fields } = args;
  const pageId = pageIdOf(ownerId, pageDigest(taskId));
  const owner = nameColumns(ownerId, args.owner);
  const taskFor = nameColumns(ownerId, args.for);
  const row = {
    workspaceId: args.workspaceId,
    fileId: args.fileId,
    fileVersion: args.fileVersion,
    type: 'task',
    kind: 'task',
    date: fields.firstDate || fields.updatedAt || null,
    partOf: fields.track ? pageIdOf(ownerId, fields.track) : null,
    affects: [],
    causedBy: [],
    supersedes: [],
    links: [],
    sourceIds: fields.sourceIds,
    personKeys: [...new Set([owner.key, taskFor.key].filter((key): key is string => key !== null))],
    taskText: args.taskText,
    state: fields.state || null,
    ownerLabel: owner.name,
    ownerKey: owner.key,
    taskForLabel: taskFor.name,
    taskForKey: taskFor.key,
    pageUpdatedAt: fields.updatedAt || null,
    due: fields.due || null,
    ticketKey: args.ticket,
    createdFrom: fields.createdFrom || null,
    firstSourceId: fields.firstSourceId || null,
    lastDate: fields.lastDate || null,
  };
  await saveRow(ownerId, pageId, row);
  return { pageId };
}
