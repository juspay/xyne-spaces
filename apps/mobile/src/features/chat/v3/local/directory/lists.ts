import { useCallback, useEffect, useMemo } from 'react';
import type { QueryResultType } from '@rocicorp/zero';
import { BookmarkEntityType, type Bookmark, type ChannelParticipant } from '@xyne/shared';

import type { ChatDb, Exec } from '../db/open';
import type { OpArgs } from '../ops/kinds';
import { isMemberOp } from '../ops/memberOps';
import { isShortcutOp } from '../ops/shortcutOps';
import { pendingOps } from '../ops/store';
import {
  withPendingDrafts,
  withPendingScheduled,
  type DraftRow,
  type ScheduledRow,
} from './drafts';
import { commit, newBatch, warn, type Batch } from './known';
import { mirrorParticipants, writeParticipantsIn } from './mirror';
import {
  patchQueryRowsIn,
  queryKeyOf,
  useStoredQuery,
  type ListAnswer,
  type Owner,
  type QueryRequest,
  type StoredList,
} from './queryRows';
import { readParticipants } from './store';
import { useOpsVersion, useOwnerDb, useStoredRead } from './useStored';

/**
 * The channel lists that I change (pinned, bookmarks, members) as V2's optimistic mutators show
 * them while my ops are pending. Applied when reading; only an op the server took is stored
 * (`storeListOp`), never the pending ones.
 */

/** A row of the pinned query: a pinned conversation with its initial message and authors. */
export type PinnedRow = QueryResultType<
  (typeof import('@/src/zero/queries'))['queries']['getPinnedMessegesV2']
>[number];

type Op<K extends OpArgs['kind']> = Extract<OpArgs, { kind: K }>;
const pendingOf = <K extends OpArgs['kind']>(db: ChatDb, kind: K): Op<K>[] =>
  pendingOps(db).flatMap(({ args }) => (args.kind === kind ? [args as Op<K>] : []));

// A conversation pinned before the server answered, from the chat's stored row, shaped as the
// pinned query's (the list reads the attachments from its initial message).
const pinnedFromChat = (db: ChatDb, channelId: string, conversationId: string): PinnedRow[] => {
  const found = db.read('SELECT json FROM items WHERE scope=? AND id=?', [
    `c:${channelId}`,
    conversationId,
  ])[0];
  if (!found) return [];
  const item = JSON.parse(String(found['json'])) as { initialMessageAttachments?: unknown };
  const initialMessage = { attachments: item.initialMessageAttachments ?? [] };
  return [{ ...item, pinned: true, initialMessage } as unknown as PinnedRow];
};

/**
 * The channel's pinned list with my pending pins and unpins (the last on each conversation wins).
 * `ops`: my pending ones, or one the server took when its effect is stored (see `storeListOp`).
 */
export function withPendingPins(
  db: ChatDb,
  channelId: string,
  rows: readonly PinnedRow[],
  ops: readonly Op<'pin'>[] = pendingOf(db, 'pin'),
): readonly PinnedRow[] {
  const wanted = new Map<string, boolean>();
  for (const op of ops) {
    if (op.channelId === channelId) wanted.set(op.conversationId, op.pinned);
  }
  if (wanted.size === 0) return rows;
  const has = new Set(rows.map(r => r.conversationId));
  const kept = rows.filter(r => wanted.get(r.conversationId) !== false);
  const added = [...wanted].flatMap(([id, pinned]) =>
    pinned && !has.has(id) ? pinnedFromChat(db, channelId, id) : [],
  );
  return added.length === 0 && kept.length === rows.length ? rows : [...added, ...kept];
}

type Me = { userId: string; workspaceId: string };

// What the completing remove leaves in the metadata (as its mutator does).
const completed = (metadata: unknown, at: number): Bookmark['metadata'] => {
  const next = metadata && typeof metadata === 'object' && !Array.isArray(metadata);
  const {
    reminder: _r,
    snoozeUntil: _s,
    ...rest
  } = (next ? metadata : {}) as Record<string, unknown>;
  const completion = { done: true, completedAt: new Date(at).toISOString() };
  return { ...rest, completion } as Bookmark['metadata'];
};

/**
 * My bookmarks with my pending adds, removes and changes, in the order made, as the mutators set
 * them (`ops` as in `withPendingPins`).
 */
export function withPendingBookmarks(
  db: ChatDb,
  me: Me,
  rows: readonly Bookmark[],
  ops: readonly Op<'bookmark'>[] = pendingOf(db, 'bookmark'),
): readonly Bookmark[] {
  if (ops.length === 0) return rows;
  const shown = [...rows];
  for (const op of ops) {
    const at = shown.findIndex(
      b => b.entityId === op.messageId && b.entityType === BookmarkEntityType.MESSAGE,
    );
    const row = shown[at];
    const active = row && !row.isDeleted && !row.isCompleted;
    const updatedAt = op.timestamp;
    const metadata = (op.metadata ?? null) as Bookmark['metadata'];
    if (op.mode === 'add' && !row) {
      shown.unshift({
        ...{ id: op.bookmarkId ?? '', ...me, entityId: op.messageId },
        ...{ entityType: BookmarkEntityType.MESSAGE, createdAt: updatedAt, updatedAt },
        ...{ isDeleted: false, isCompleted: false, metadata },
      });
    } else if (op.mode === 'add' && row && !active) {
      shown[at] = { ...row, isDeleted: false, isCompleted: false, updatedAt, metadata };
    } else if (active && op.mode === 'update') {
      shown[at] = { ...row, updatedAt, metadata };
    } else if (active && op.markAsDone) {
      shown[at] = {
        ...row,
        isCompleted: true,
        updatedAt,
        metadata: completed(row.metadata, updatedAt),
      };
    } else if (active && op.mode === 'remove') {
      shown.splice(at, 1); // deleted: out of the query
    }
  }
  return shown;
}

/** The channel's members with my pending role changes and removals (`ops` as in `withPendingPins`). */
export function withPendingMembers(
  db: ChatDb,
  channelId: string,
  rows: readonly ChannelParticipant[],
  ops: readonly OpArgs[] = pendingOps(db).map(op => op.args),
): readonly ChannelParticipant[] {
  let shown = rows;
  for (const args of ops) {
    if (!isMemberOp(args) || args.channelId !== channelId) continue;
    const { targetUserId } = args;
    shown =
      args.kind === 'memberRemove'
        ? shown.filter(p => p.userId !== targetUserId)
        : shown.map(p => (p.userId === targetUserId ? { ...p, role: args.newRole } : p));
  }
  return shown;
}

const pinnedId = (row: PinnedRow): string => row.conversationId;
const ownId = (row: { id: string }): string => row.id;

// The rows of a list of mine name me, so they stand in for the owner the database is opened for.
const meOf = (rows: readonly unknown[], userKey: 'userId' | 'senderId'): Me => {
  const row = (rows[0] ?? {}) as Record<string, unknown>;
  return { userId: String(row[userKey] ?? ''), workspaceId: String(row['workspaceId'] ?? '') };
};

/**
 * The server took a list op: its effect is written to the stored lists it shows on, with the same
 * function that lays it over them while pending, so they match the server once the op is removed
 * (until the next fresh answer). A list with nothing stored is left alone. Null for other ops.
 */
export function storeListOp(db: ChatDb, args: OpArgs): Promise<void> | null {
  // Lazy, so the list hooks still load where Zero cannot (the render tests).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { queries } = require('@/src/zero/queries') as typeof import('@/src/zero/queries');
  const patch = ((): ((exec: Exec, batch: Batch) => Promise<void>) | null => {
    if (args.kind === 'pin') {
      const { channelId } = args;
      const keys = [true, false].map(isMember =>
        queryKeyOf(queries.getPinnedMessegesV2({ channelId, isMember })),
      );
      return async (exec, batch) => {
        for (const key of keys) {
          await patchQueryRowsIn<PinnedRow>(exec, db, batch, key, pinnedId, rows =>
            withPendingPins(db, channelId, rows, [args]),
          );
        }
      };
    }
    if (args.kind === 'bookmark') {
      const key = queryKeyOf(queries.userBookmarks());
      return (exec, batch) =>
        patchQueryRowsIn<Bookmark>(exec, db, batch, key, ownId, rows =>
          withPendingBookmarks(db, meOf(rows, 'userId'), rows, [args]),
        );
    }
    if (isMemberOp(args)) {
      return async (exec, batch) => {
        const sql = 'SELECT json FROM channel_participants WHERE channelId=? ORDER BY id';
        const rows = (await exec(sql, [args.channelId])).map(
          r => JSON.parse(String(r['json'])) as ChannelParticipant,
        );
        if (rows.length === 0) return;
        const next = withPendingMembers(db, args.channelId, rows, [args]);
        await writeParticipantsIn(exec, db, batch, args.channelId, next);
      };
    }
    if (isShortcutOp(args) && args.kind !== 'missedCallsRead') {
      const drafts = queryKeyOf(queries.userDrafts());
      const scheduled = queryKeyOf(queries.userDelayedMessages());
      return async (exec, batch) => {
        await patchQueryRowsIn<DraftRow>(exec, db, batch, drafts, ownId, rows =>
          withPendingDrafts(db, rows, [args]),
        );
        await patchQueryRowsIn<ScheduledRow>(exec, db, batch, scheduled, ownId, rows =>
          withPendingScheduled(db, meOf(rows, 'senderId'), rows, [args]),
        );
      };
    }
    return null;
  })();
  if (!patch) return null;
  const batch = newBatch();
  return db.write(exec => patch(exec, batch)).then(() => commit(db, batch));
}

/** The channel's pinned list from SQLite with my pending pins (see `useStoredQuery`). */
export function useStoredPinned(
  enabled: boolean,
  owner: Owner,
  request: QueryRequest,
  channelId: string,
  answer: ListAnswer<PinnedRow>,
): StoredList<PinnedRow> | null {
  const overlay = useCallback(
    (db: ChatDb, rows: readonly PinnedRow[]) => withPendingPins(db, channelId, rows),
    [channelId],
  );
  return useStoredQuery(enabled, owner, request, answer, pinnedId, overlay);
}

/** My bookmarks from SQLite with my pending bookmark ops (see `useStoredQuery`). */
export function useStoredBookmarks(
  enabled: boolean,
  owner: Owner,
  request: QueryRequest,
  answer: ListAnswer<Bookmark>,
): StoredList<Bookmark> | null {
  const userId = owner.userId ?? '';
  const workspaceId = owner.workspaceId ?? '';
  const overlay = useCallback(
    (db: ChatDb, rows: readonly Bookmark[]) =>
      withPendingBookmarks(db, { userId, workspaceId }, rows),
    [userId, workspaceId],
  );
  return useStoredQuery(enabled, owner, request, answer, ownId, overlay);
}

const NO_MEMBERS: readonly ChannelParticipant[] = [];

/**
 * A channel's members from SQLite (the table a chat's header keeps), for the owner: Zero's live
 * answer is written there first (it is the whole set), and my pending member ops are laid over.
 * Null while off or before the owner's database opens; then it subscribes to nothing.
 */
export function useStoredParticipants(
  enabled: boolean,
  { userId, workspaceId }: Owner,
  channelId: string,
  { rows, isLive }: ListAnswer<ChannelParticipant>,
): StoredList<ChannelParticipant> | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  useEffect(() => {
    if (!db || !channelId || !rows || !isLive) return;
    mirrorParticipants(db, channelId, rows).catch(warn('members write'));
  }, [db, channelId, rows, isLive]);
  const read = useCallback((d: ChatDb) => readParticipants(d, channelId), [channelId]);
  const stored = useStoredRead(db, ['channel_participants'], read, NO_MEMBERS);
  const ops = useOpsVersion(enabled);
  return useMemo(() => {
    if (!db) return null;
    const local = stored.length > 0;
    const shown = withPendingMembers(db, channelId, local ? stored : (rows ?? NO_MEMBERS));
    return { rows: shown, source: local ? 'local' : 'zero' };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals an op change
  }, [db, channelId, stored, rows, ops]);
}
