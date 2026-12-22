/**
 * The brain_pages row of a wiki page or a task. Written twice with the same values: by the write itself
 * (writePage, writeTask), so links and generated sections are right as soon as it is saved, and by the
 * file job (brainIndexer.ts), which reads them from the stored file, so the file stays the source of truth.
 */
import { pageDocId, type BrainPageFields, type BrainTaskFields } from '@xyne/brain-core';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { nameKeys } from './brainRelated';

export async function savePageRow(args: {
  ownerId: string;
  workspaceId: string;
  fileId: string;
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
  await db.brainPage.upsert({
    where: { ownerUserId_slug: { ownerUserId: ownerId, slug } },
    create: { ownerUserId: ownerId, slug, ...row },
    update: row,
  });
  return { pageId };
}

export async function saveTaskRow(args: {
  ownerId: string;
  workspaceId: string;
  fileId: string;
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
  await db.brainPage.upsert({
    where: { ownerUserId_slug: { ownerUserId: ownerId, slug: taskId } },
    create: { ownerUserId: ownerId, slug: taskId, ...row },
    update: row,
  });
  return { pageId };
}
