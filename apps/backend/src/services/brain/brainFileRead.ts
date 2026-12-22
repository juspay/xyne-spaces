/**
 * A page's or task's file as saved, with its version: what a change to it starts from. Read from the
 * Knowledge Base, not from search, which has a file only after its index job, so a change never starts
 * from an older text than the version it replaces. The text stays encrypted: the encryption service
 * opens the stored file and returns it sealed (extractItem).
 */
import { TASK_ID_RE, TASKS_FOLDER, taskFileName } from '@xyne/brain-core';
import { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { ensureBrainCollection } from '@/bypassAcl/brainServices';
import { keepBuildAlive } from './brainBuildLock';
import { extractItem } from './brainIndexer';
import { BrainWriteError } from './brainWrites';

export type BrainFileType = 'thing' | 'event' | 'task';

/** `id`: a page's slug or docId (`p_…`), or a task's id (`t_…`), in the person's own Brain. */
export async function readBrainFile(
  userId: string,
  workspaceId: string,
  id: string,
): Promise<{ id: string; type: BrainFileType; version: number; markdown: UnreadableString }> {
  await keepBuildAlive(userId);
  const brain = await ensureBrainCollection(userId, workspaceId);
  const isTask = TASK_ID_RE.test(id);

  // A docId is a hash of the slug: its row has the slug.
  const named = id.startsWith('p_') ? await db.brainPage.findFirst({ where: { ownerUserId: userId, pageId: id }, select: { slug: true } }) : null;
  const slug = named?.slug ?? id;

  const typeOf: Record<string, BrainFileType> = isTask
    ? { [brain.byPath[TASKS_FOLDER]!]: 'task' }
    : { [brain.byPath['wiki/thing']!]: 'thing', [brain.byPath['wiki/event']!]: 'event' };
  // The version and the text are of this one item: a newer version is another item.
  const item = await db.collectionItem.findFirst({
    where: { collectionId: { in: Object.keys(typeOf) }, name: isTask ? taskFileName(id) : `${slug}.md`, isLatest: true, deletedAt: null },
    select: { id: true, name: true, collectionId: true, versionNumber: true },
  });
  if (!item) throw new BrainWriteError(404, `No ${isTask ? 'task' : 'page'} "${id}" in this brain`);

  const type = typeOf[item.collectionId]!;
  const { sealed } = await extractItem(item, workspaceId, `brain-${type}`);
  // A task's `body` is its whole file.
  const markdown = type === 'task' ? sealed.body : sealed.file;
  if (!(markdown instanceof UnreadableString)) throw new Error(`brain: no text for item ${item.id}`);
  return { id: slug, type, version: item.versionNumber, markdown };
}
