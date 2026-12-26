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
import { askedPageId, pageFileName } from './brainPageIds';
import { BrainWriteError } from './brainWrites';

export type BrainFileType = 'thing' | 'event' | 'task';

/** `id` (a `brainRefs` fact): a page's docId (`p_…`) or digest, or a task's id (`t_…`), in the person's own Brain. Answers with the docId or the task's id. */
export async function readBrainFile(
  userId: string,
  workspaceId: string,
  id: string,
): Promise<{ id: string; type: BrainFileType; version: number; markdown: UnreadableString }> {
  await keepBuildAlive(userId);
  const brain = await ensureBrainCollection(userId, workspaceId);
  const isTask = TASK_ID_RE.test(id);

  const pageId = isTask ? null : askedPageId(userId, id);
  if (!isTask && !pageId) throw new BrainWriteError(404, 'No such page in this brain');

  const typeOf: Record<string, BrainFileType> = isTask
    ? { [brain.byPath[TASKS_FOLDER]!]: 'task' }
    : { [brain.byPath['wiki/thing']!]: 'thing', [brain.byPath['wiki/event']!]: 'event' };
  // The version and the text are of this one item: a newer version is another item.
  const item = await db.collectionItem.findFirst({
    where: { collectionId: { in: Object.keys(typeOf) }, name: pageId ? pageFileName(pageId) : taskFileName(id), isLatest: true, deletedAt: null },
    select: { id: true, name: true, collectionId: true, versionNumber: true },
  });
  if (!item) throw new BrainWriteError(404, `No such ${isTask ? 'task' : 'page'} in this brain`);

  const type = typeOf[item.collectionId]!;
  const { sealed } = await extractItem(item, workspaceId, `brain-${type}`);
  // A task's `body` is its whole file.
  const markdown = type === 'task' ? sealed.body : sealed.file;
  if (!(markdown instanceof UnreadableString)) throw new Error(`brain: no text for item ${item.id}`);
  return { id: pageId ?? id, type, version: item.versionNumber, markdown };
}
