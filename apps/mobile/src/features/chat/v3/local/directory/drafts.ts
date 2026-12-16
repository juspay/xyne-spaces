import { useCallback, useMemo } from 'react';
import type { QueryResultType } from '@rocicorp/zero';
import { MessageType, parseInitialMessageMd } from '@xyne/shared';
import { buildPendingThreadMessage } from '@xyne/shared/messages';

import type { ChatDb } from '../db/open';
import { messageEdit } from '../mutations/rowEdits';
import { isShortcutOp, type ShortcutOpArgs } from '../ops/shortcutOps';
import { pendingOps } from '../ops/store';
import { outboxEntries, scopeOfEntry, type OutboxEntry } from '../outbox/store';
import {
  pagedKeyOf,
  queryKeyOf,
  readQueryRows,
  useStoredQuery,
  type ListAnswer,
  type Owner,
  type QueryRequest,
  type StoredList,
} from './queryRows';
import { useOpsVersion, useOutboxVersion, useOwnerDb, useStoredRead } from './useStored';

/**
 * My Drafts, Scheduled and Sent lists as V2's optimistic mutators show them while my ops (and
 * unsent messages) are pending. Applied when reading; only an op the server took is stored
 * (`storeListOp`), never the pending ones.
 */

type Queries = (typeof import('@/src/zero/queries'))['queries'];
export type DraftRow = QueryResultType<Queries['userDrafts']>[number];
export type ScheduledRow = QueryResultType<Queries['userDelayedMessages']>[number];
export type SentRow = QueryResultType<Queries['userSentMessagesPaginated']>[number];
type Me = { userId: string; workspaceId: string };
type Create = Extract<ShortcutOpArgs, { kind: 'scheduledCreate' }>;

const myOps = (db: ChatDb): ShortcutOpArgs[] =>
  pendingOps(db).flatMap(({ args }) => (isShortcutOp(args) ? [args] : []));

// The draft `delayedMessages.create` moves into the scheduled message: the channel's (or
// thread's) own draft of mine, not a draft of an edit or a twin's.
const takesDraft = (op: Create, row: DraftRow & { origin?: string | null }): boolean =>
  row.id === op.id ||
  (row.channelId === op.channelId &&
    (row.conversationId ?? null) === (op.conversationId ?? null) &&
    row.messageId == null &&
    (row.origin == null || row.origin === 'user'));

/**
 * My drafts less those my pending send, delete or schedule takes away (`ops`: my pending ones; one
 * the server took when its effect is stored, see `storeListOp`).
 */
export function withPendingDrafts(
  db: ChatDb,
  rows: readonly DraftRow[],
  ops: readonly ShortcutOpArgs[] = myOps(db),
): readonly DraftRow[] {
  if (ops.length === 0) return rows;
  const gone = new Set(
    ops.flatMap(op => (op.kind === 'draftSend' || op.kind === 'draftDelete' ? [op.id] : [])),
  );
  const made = ops.flatMap(op => (op.kind === 'scheduledCreate' ? [op] : []));
  const shown = rows.filter(row => !gone.has(row.id) && !made.some(op => takesDraft(op, row)));
  return shown.length === rows.length ? rows : shown;
}

// A scheduled message made before the server answered, as its mutator inserts it.
const created = (op: Create, me: Me): ScheduledRow =>
  ({
    workspaceId: me.workspaceId,
    id: op.id,
    channelId: op.channelId,
    conversationId: op.conversationId ?? null,
    senderId: me.userId,
    content: op.content.trim(),
    hasAttachment: op.hasAttachment,
    scheduledFor: op.scheduledFor,
    status: 'PENDING',
    failureReason: null,
    sentAt: null,
    createdAt: op.timestamp,
    updatedAt: op.timestamp,
    attachments: [],
  }) as unknown as ScheduledRow;

/**
 * My pending scheduled messages with my pending ops (or `ops`, as `withPendingDrafts`), in the
 * order made: one sent now or cancelled leaves the list (it is no longer pending), a reschedule
 * moves it, a new one is added.
 */
export function withPendingScheduled(
  db: ChatDb,
  me: Me,
  rows: readonly ScheduledRow[],
  ops: readonly ShortcutOpArgs[] = myOps(db),
): readonly ScheduledRow[] {
  const mine = ops.filter(op => op.kind.startsWith('scheduled'));
  if (mine.length === 0) return rows;
  let shown = rows;
  for (const op of mine) {
    if (op.kind === 'scheduledCreate') {
      if (!shown.some(r => r.id === op.id)) shown = [created(op, me), ...shown];
    } else if (op.kind === 'scheduledReschedule') {
      const { scheduledFor, timestamp: updatedAt } = op;
      shown = shown.map(r => (r.id === op.id ? { ...r, scheduledFor, updatedAt } : r));
    } else if ('id' in op) {
      shown = shown.filter(r => r.id !== op.id);
    }
  }
  return shown;
}

type SendOp = Extract<ShortcutOpArgs, { kind: 'draftSend' | 'scheduledSendNow' }>;
const isSend = (args: { kind: string }): args is SendOp =>
  args.kind === 'draftSend' || args.kind === 'scheduledSendNow';
// What a sent draft or scheduled message is built from (its stored list row).
type Source = {
  channelId: string;
  conversationId?: string | null;
  workspaceId?: string | null;
  content: string;
  senderId?: string;
  userId?: string;
};

/**
 * My drafts and scheduled messages sent before the server answered (send, send now), each as an
 * unsent message built from its stored list row, so its chat and Sent show it as they show my
 * unsent messages, until the server takes the op. Its id is the draft's or scheduled message's;
 * the server's message gets another, so a place holding the server's copy drops it
 * (`isServerCopy`). None for a row not stored.
 */
export function shortcutSends(db: ChatDb): OutboxEntry[] {
  const sends = pendingOps(db).flatMap(({ args }) => (isSend(args) ? [args] : []));
  if (sends.length === 0) return [];
  // Lazy, as in `storeListOp`: the list hooks still load where Zero cannot.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { queries } = require('@/src/zero/queries') as typeof import('@/src/zero/queries');
  const byId = new Map<string, Source>();
  for (const request of [queries.userDrafts(), queries.userDelayedMessages()]) {
    for (const row of readQueryRows<Source & { id: string }>(db, queryKeyOf(request))) {
      byId.set(row.id, row);
    }
  }
  return sends.flatMap((op): OutboxEntry[] => {
    const row = byId.get(op.id);
    if (!row) return [];
    const thread = !!row.conversationId;
    return [
      {
        messageId: op.id,
        conversationId: row.conversationId || op.id,
        channelId: row.channelId,
        workspaceId: row.workspaceId ?? null,
        kind: thread ? 'thread' : 'channel',
        senderId: row.senderId ?? row.userId ?? '',
        content: row.content,
        text: row.content,
        timestamp: op.timestamp,
        type: MessageType.USER,
        sessionId: '',
        zeroStateAtSend: 'disconnected',
        mutatorFired: false,
        mutatorAppError: false,
        state: 'queued',
        runId: '',
      },
    ];
  });
}

/** Whether `id` is the draft or scheduled message of a pending send (see `shortcutSends`). */
export const isShortcutSend = (db: ChatDb, id: string): boolean =>
  !!id && pendingOps(db).some(({ args }) => isSend(args) && args.id === id);

// The server stamps a sent scheduled message with its own clock, which may run behind mine.
const CLOCK_SLACK_MS = 60_000;

/** Whether a stored message (mine, the same text, made since the send) is the send's server copy. */
export const isServerCopy = (
  e: OutboxEntry,
  row: { senderId?: unknown; content?: unknown; createdAt?: unknown },
): boolean =>
  row.senderId === e.senderId &&
  Number(row.createdAt) >= e.timestamp - CLOCK_SLACK_MS &&
  String(row.content ?? '').trim() === e.content.trim();

const EMPTY_SENDS: readonly OutboxEntry[] = [];

/** The scope's `shortcutSends` whose server copy is not stored in it yet. */
export function shortcutSendsForScope(db: ChatDb, scope: string): readonly OutboxEntry[] {
  const sends = shortcutSends(db).filter(e => scopeOfEntry(e) === scope);
  if (sends.length === 0) return EMPTY_SENDS;
  const since = Math.min(...sends.map(e => e.timestamp)) - CLOCK_SLACK_MS;
  const stored = db
    .read('SELECT json FROM items WHERE scope=? AND createdAt>=?', [scope, since])
    .map(r => {
      const row = JSON.parse(String(r['json'])) as Record<string, unknown>;
      if (scope.startsWith('t:')) return row;
      // A channel row is the conversation: its message is in `initial_message_md`.
      const md = row['initial_message_md'];
      const message = parseInitialMessageMd(typeof md === 'string' ? md : null);
      return { senderId: row['createdBy'], content: message?.content, createdAt: row['createdAt'] };
    });
  const shown = sends.filter(e => !stored.some(row => isServerCopy(e, row)));
  return shown.length === 0 ? EMPTY_SENDS : shown;
}

const newestFirst = (a: SentRow, b: SentRow): number =>
  b.createdAt - a.createdAt || (a.messageId < b.messageId ? 1 : a.messageId > b.messageId ? -1 : 0);

/**
 * My sent messages as Zero's optimistic sends, edits and deletes show them: my unsent messages
 * on top (a failed one is not: Zero rolls it back), with my sent drafts and scheduled messages
 * (`shortcutSends`) until their server copy is stored, my pending edits applied, and my pending
 * deletes gone. The same array when nothing is laid over.
 */
export function withPendingSent(db: ChatDb, rows: readonly SentRow[]): readonly SentRow[] {
  const edits = new Map<string, string>();
  const deleted = new Set<string>();
  for (const { args } of pendingOps(db)) {
    if (args.kind === 'edit') edits.set(args.messageId, args.content); // the last one ends it
    if (args.kind === 'delete') deleted.add(args.messageId);
  }
  const has = new Set(rows.map(r => r.messageId));
  const unsent = [
    ...outboxEntries(db).filter(e => e.state !== 'failed' && !has.has(e.messageId)),
    ...shortcutSends(db).filter(e => !rows.some(row => isServerCopy(e, row))),
  ];
  if (unsent.length === 0 && edits.size === 0 && deleted.size === 0) return rows;
  const added = unsent.map(e => {
    const message = buildPendingThreadMessage(e) as unknown as SentRow;
    // A thread reply is never its thread's first message: any other id marks it a reply.
    const initialMessageId = e.kind === 'thread' ? e.conversationId : e.messageId;
    const conversation = {
      conversationId: e.conversationId,
      channelId: e.channelId,
      initialMessageId,
    };
    return { ...message, conversation } as unknown as SentRow;
  });
  const shown = [...added, ...rows]
    .filter(row => !deleted.has(row.messageId))
    .map(row => {
      const content = edits.get(row.messageId);
      if (content === undefined) return row;
      const copy = { scope: 't:', id: row.messageId, createdAt: row.createdAt, json: '' };
      return messageEdit(content)({ ...copy, data: row }) as unknown as SentRow;
    });
  if (shown.length === rows.length && shown.every((row, i) => row === rows[i])) return rows;
  return added.length > 0 ? shown.sort(newestFirst) : shown;
}

const ownId = (row: { id: string }): string => row.id;

/** My drafts from SQLite with my pending draft ops (see `useStoredQuery`). */
export function useStoredDrafts(
  enabled: boolean,
  owner: Owner,
  request: QueryRequest,
  answer: ListAnswer<DraftRow>,
): StoredList<DraftRow> | null {
  return useStoredQuery(enabled, owner, request, answer, ownId, withPendingDrafts);
}

/** My pending scheduled messages from SQLite with my pending scheduled ops. */
export function useStoredScheduled(
  enabled: boolean,
  owner: Owner,
  request: QueryRequest,
  answer: ListAnswer<ScheduledRow>,
): StoredList<ScheduledRow> | null {
  const userId = owner.userId ?? '';
  const workspaceId = owner.workspaceId ?? '';
  const overlay = useCallback(
    (db: ChatDb, rows: readonly ScheduledRow[]) =>
      withPendingScheduled(db, { userId, workspaceId }, rows),
    [userId, workspaceId],
  );
  return useStoredQuery(enabled, owner, request, answer, ownId, overlay);
}

/**
 * My sent messages stored in SQLite (every page Zero gives the list, see `mirrorQueryPage`),
 * newest first, with my unsent messages and pending edits and deletes once any are stored; null
 * while off or before the owner's database opens (then it subscribes to nothing).
 */
export function useStoredSent(
  enabled: boolean,
  { userId, workspaceId }: Owner,
  request: QueryRequest,
): readonly SentRow[] | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  const queryKey = pagedKeyOf(request);
  const read = useCallback((d: ChatDb) => readQueryRows<SentRow>(d, queryKey), [queryKey]);
  const stored = useStoredRead<readonly SentRow[] | null>(db, ['query_rows'], read, null);
  const ops = useOpsVersion(enabled);
  const unsent = useOutboxVersion(enabled);
  return useMemo(
    () => (db && stored && stored.length > 0 ? withPendingSent(db, stored) : stored),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the versions signal a change
    [db, stored, ops, unsent],
  );
}
