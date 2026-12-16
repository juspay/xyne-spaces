import { useCallback, useEffect, useMemo } from 'react';
import { ConversationParticipation } from '@xyne/shared';
import { buildPendingThreadMessage } from '@xyne/shared/messages';

import { chatDbFor } from '../chatDb';
import type { ChatDb, Exec } from '../db/open';
import { messageEdit } from '../mutations/rowEdits';
import { pendingOps } from '../ops/store';
import { outboxEntries, type OutboxEntry } from '../outbox/store';
import { deleteIds, forget, mirrorAnswer, upsert, warn, type Batch } from './known';
import {
  readThreadList,
  readThreadPreview,
  type ThreadListRow,
  type ThreadPreviewRow,
} from './store';
import { useOpsVersion, useOutboxVersion, useOwnerDb, useStoredRead } from './useStored';

/** What the Threads list shows of a thread: every reply up to this many, else the last two. */
export const MAX_SHOWN_REPLIES = 3;
export const TAIL_REPLIES_TO_SHOW = 2;

type Owner = { userId: string; workspaceId: string };
type Cursor = { lastReplyAt: number; id: string };
/** A page of the Threads query, fetched from `start` (null: the top); `complete`: shorter than a page. */
export type ThreadsPage = { isLive: boolean; start: Cursor | null; complete: boolean };
type Message = ThreadPreviewRow['messages'][number];

const keyOf = (row: ThreadListRow): Cursor => ({ lastReplyAt: row.lastReplyAt ?? 0, id: row.id });

// A live page is the whole list from its start down to its last row (or to the end when
// complete): a stored row inside that stretch it lacks is gone (unfollowed), with its preview. On
// the first page the stretch starts at its first row, so a row newer than the page is kept.
async function deleteMissingIn(
  exec: Exec,
  batch: Batch,
  rows: readonly ThreadListRow[],
  page: ThreadsPage,
): Promise<void> {
  const top = page.start ?? keyOf(rows[0] as ThreadListRow);
  const params: unknown[] = [top.lastReplyAt, top.id];
  let where = page.start ? '(lastReplyAt, id) < (?, ?)' : '(lastReplyAt, id) <= (?, ?)';
  if (!page.complete) {
    const last = keyOf(rows[rows.length - 1] as ThreadListRow);
    where += ' AND (lastReplyAt, id) >= (?, ?)';
    params.push(last.lastReplyAt, last.id);
  }
  const keep = new Set(rows.map(r => r.id));
  const gone = (
    await exec(
      `SELECT id, json_extract(json, '$.conversationId') AS conversationId
        FROM conversation_participants WHERE ${where}`,
      params,
    )
  ).filter(r => !keep.has(String(r['id'])));
  const ids = gone.map(r => String(r['id']));
  const previews = gone.map(r => String(r['conversationId']));
  await deleteIds(exec, 'conversation_participants', ids);
  forget(batch, 'conversation_participants', ids);
  await deleteIds(exec, 'conversations', previews);
  forget(batch, 'conversations', previews);
}

/**
 * A page of the Threads list. Live, changed rows are written and the stored rows inside its
 * stretch that it lacks are deleted (an empty page deletes nothing). A cached copy only fills an
 * empty table.
 */
export async function mirrorThreadsPage(
  db: ChatDb,
  rows: readonly ThreadListRow[],
  page: ThreadsPage,
): Promise<void> {
  if (rows.length === 0) return;
  await mirrorAnswer(
    db,
    { key: 'threadsPage', rows, isLive: page.isLive, table: 'conversation_participants' },
    async (exec, batch) => {
      if (page.isLive) await deleteMissingIn(exec, batch, rows, page);
      await upsert(exec, db, batch, 'conversation_participants', rows);
    },
  );
}

/** The preview as stored: no participant row, and only the messages the list shows. */
export const previewShape = (row: ThreadPreviewRow): ThreadPreviewRow => {
  const { messages, ...rest }: ThreadPreviewRow & { participants?: unknown } = row;
  delete rest.participants;
  const all = (row.replyCount ?? 0) <= MAX_SHOWN_REPLIES || messages.length <= 3;
  const kept = all ? messages : [...messages.slice(0, 1), ...messages.slice(-TAIL_REPLIES_TO_SHOW)];
  return { ...rest, messages: kept };
};

// The same answer array for the same row, so an answer handled already costs nothing.
type Keyed = { id: string; row: ThreadPreviewRow };
const answers = new WeakMap<ThreadPreviewRow, readonly Keyed[]>();
const NO_ROW: readonly Keyed[] = [];

/**
 * A thread's preview. Live, a changed preview is written, and no thread (gone, or not mine to
 * see) deletes it. A cached copy only fills an empty table.
 */
export async function mirrorThreadPreview(
  db: ChatDb,
  conversationId: string,
  row: ThreadPreviewRow | null,
  isLive: boolean,
): Promise<void> {
  if (!row && !isLive) return;
  let rows = row ? answers.get(row) : NO_ROW;
  if (!rows) {
    rows = [{ id: conversationId, row: row as ThreadPreviewRow }];
    answers.set(row as ThreadPreviewRow, rows);
  }
  await mirrorAnswer(
    db,
    { key: `threadPreview:${conversationId}`, rows, isLive, table: 'conversations' },
    async (exec, batch) => {
      if (row) {
        await upsert(exec, db, batch, 'conversations', rows, { shape: k => previewShape(k.row) });
        return;
      }
      const gone = await exec('DELETE FROM conversations WHERE id=? RETURNING id', [
        conversationId,
      ]);
      if (gone.length > 0) forget(batch, 'conversations', [conversationId]);
    },
  );
}

// My unsent thread replies (a failed one is not: Zero rolls it back), by thread, oldest first.
const unsentReplies = (db: ChatDb): Map<string, OutboxEntry[]> => {
  const byThread = new Map<string, OutboxEntry[]>();
  for (const e of outboxEntries(db)) {
    if (e.kind !== 'thread' || e.state === 'failed') continue;
    byThread.set(e.conversationId, [...(byThread.get(e.conversationId) ?? []), e]);
  }
  return byThread;
};

/**
 * The Threads list as `messages.send` leaves it while my reply is unconfirmed: the thread's row
 * (mine, if stored) takes the reply's time as its last reply and read, is followed and mine, and
 * moves up. Once the server's row is as new it wins. Only applied when reading; the same array
 * when nothing is laid over.
 */
export function withPendingThreadWork(
  db: ChatDb,
  rows: readonly ThreadListRow[],
): readonly ThreadListRow[] {
  const unsent = unsentReplies(db);
  if (unsent.size === 0) return rows;
  let changed = false;
  const shown = rows.map(row => {
    const last = unsent.get(row.conversationId)?.at(-1);
    if (!last || last.timestamp <= (row.lastReplyAt ?? -Infinity)) return row;
    changed = true;
    const at = last.timestamp;
    const participationType = ConversationParticipation.AUTHOR;
    return { ...row, lastReplyAt: at, lastReadAt: at, isSubscribed: true, participationType };
  });
  if (!changed) return rows;
  // The stored list's order (`readThreadList`): latest reply, then id, first.
  return shown.sort(
    (a, b) =>
      (b.lastReplyAt ?? 0) - (a.lastReplyAt ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

/**
 * A thread's preview as V2 shows it with my unconfirmed work: my unsent replies added (built as
 * `messages.send` inserts them) and my pending edits applied. The same object when none applies.
 */
export function withPendingPreview(db: ChatDb, preview: ThreadPreviewRow): ThreadPreviewRow {
  const has = new Set(preview.messages.map(m => m.messageId));
  const replies = (unsentReplies(db).get(preview.conversationId) ?? []).filter(
    e => !has.has(e.messageId),
  );
  const edits = new Map<string, string>();
  for (const { args } of pendingOps(db)) {
    if (args.kind === 'edit') edits.set(args.messageId, args.content); // the last one ends it
  }
  if (replies.length === 0 && !preview.messages.some(m => edits.has(m.messageId))) return preview;
  const scope = `t:${preview.channelId}:${preview.conversationId}`;
  const messages = [...preview.messages, ...replies.map(buildPendingThreadMessage)]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(m => {
      const content = edits.get(m.messageId);
      if (content === undefined) return m;
      const copy = { scope, id: m.messageId, createdAt: m.createdAt, json: '' };
      return messageEdit(content)({ ...copy, data: m }) as Message;
    });
  return { ...preview, messages };
}

/** Where the Threads list writes each page Zero gives it; nothing while another owner's is open. */
export function storeThreadsPage(
  owner: Owner,
  rows: readonly ThreadListRow[],
  page: ThreadsPage,
): void {
  if (rows.length === 0) return;
  void chatDbFor(owner)
    ?.then(db => mirrorThreadsPage(db, rows, page))
    .catch(warn('threads write'));
}

type MaybeOwner = { userId: string | undefined; workspaceId: string | null | undefined };

/**
 * The stored Threads list for the owner, latest reply first, with my unsent replies laid over it;
 * null while off or before the owner's database opens (then it subscribes to nothing).
 */
export function useStoredThreads(
  enabled: boolean,
  { userId, workspaceId }: MaybeOwner,
): readonly ThreadListRow[] | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  const rows = useStoredRead(db, ['conversation_participants'], readThreadList, null);
  const unsent = useOutboxVersion(enabled);
  return useMemo(
    () => (db && rows ? withPendingThreadWork(db, rows) : rows),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals a change
    [db, rows, unsent],
  );
}

/** Zero's answer for a thread: `complete` once it settled, `isLive` when the server's. */
export type PreviewAnswer = { row: ThreadPreviewRow | null; complete: boolean; isLive: boolean };

/**
 * A thread's preview from SQLite, for the owner: Zero's settled answer is written there first,
 * and my unsent replies and pending edits are laid over it. Null while none is stored; undefined
 * while off or before the owner's database opens (then it subscribes to nothing).
 */
export function useStoredThreadPreview(
  enabled: boolean,
  { userId, workspaceId }: MaybeOwner,
  conversationId: string,
  { row, complete, isLive }: PreviewAnswer,
): ThreadPreviewRow | null | undefined {
  const db = useOwnerDb(enabled, userId, workspaceId);
  useEffect(() => {
    if (!db || !conversationId || !complete) return;
    mirrorThreadPreview(db, conversationId, row, isLive).catch(warn('thread preview write'));
  }, [db, conversationId, row, complete, isLive]);
  const read = useCallback((d: ChatDb) => readThreadPreview(d, conversationId), [conversationId]);
  const stored = useStoredRead(db, ['conversations'], read, null);
  const unsent = useOutboxVersion(enabled);
  const ops = useOpsVersion(enabled);
  return useMemo(
    () => (db ? stored && withPendingPreview(db, stored) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the versions signal a change
    [db, stored, unsent, ops],
  );
}
