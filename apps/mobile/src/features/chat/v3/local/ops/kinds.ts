import type { PromiseWithServerResult, Zero } from '@rocicorp/zero';
import { BookmarkEntityType, parseReactionsMd, type ActivityClassification } from '@xyne/shared';

import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import type { Applied, Plan } from '../mutations/patchStored';
import { deletePlan, editPlan, pinPlan, reactionPlan } from '../mutations/plans';
import * as members from './memberOps';
import * as shortcuts from './shortcutOps';
import {
  isSidebarOp,
  mutateSidebarOp,
  sidebarReads,
  sidebarRowOf,
  type SidebarOpArgs,
} from './sidebarOps';

/** What a row mutation does, in the terms of its mutator; enough to redo it after a restart. */
export type OpArgs =
  | { kind: 'edit'; channelId: string; messageId: string; content: string }
  | { kind: 'delete'; channelId: string; messageId: string }
  | {
      kind: 'react';
      channelId?: string;
      messageId: string;
      emojiName: string;
      /** The end state wanted, never a toggle: a resend must not undo itself. */
      action: 'add' | 'remove';
      userId: string;
      timestamp: number;
      /** Fixed at enqueue so a resend names the same rows the first send did. */
      reactionId?: string;
      countId?: string;
    }
  // Pin: the end state wanted; its mutator is a toggle, so the server is read before each send.
  | { kind: 'pin'; channelId: string; conversationId: string; pinned: boolean }
  // Below: bookmark and read position go to Zero at once and are recorded until the server
  // answers (`journalOp`); mark-unread is queued like a pin, as its mutator reads several rows.
  | {
      kind: 'bookmark';
      messageId: string;
      mode: 'add' | 'remove' | 'update';
      timestamp: number;
      bookmarkId?: string;
      metadata?: unknown;
      /** A remove that completes the bookmark instead (the Bookmarks list's done). */
      markAsDone?: boolean;
    }
  | {
      kind: 'unread';
      channelId: string;
      messageId: string;
      conversationId: string;
      timestamp: number;
    }
  | { kind: 'read'; channelId: string; conversationId?: string; timestamp: number }
  // My status of a DM list row, queued like a pin; star is the end state wanted (its mutator is
  // a toggle), and archive (`closeDm`) is safe to repeat.
  | { kind: 'star'; channelId: string; starred: boolean; timestamp: number }
  | { kind: 'close'; channelId: string; timestamp: number }
  // My activities, queued like a pin; both mutators only set `isRead`, so a resend is harmless.
  | { kind: 'activityRead'; activityId: string }
  | {
      kind: 'activitiesRead';
      actorAction?: string;
      classification?: ActivityClassification;
      timestamp: number;
      /** Per channel, the unread activities it covered when made: its status count drop. */
      counts: Record<string, number>;
    }
  // The channel list's sections, moves and group preference (see `sidebarOps.ts`).
  | SidebarOpArgs
  // A channel's member role changes and removals (see `memberOps.ts`).
  | members.MemberOpArgs
  // My Drafts & Sent and Calls changes (see `shortcutOps.ts`).
  | shortcuts.ShortcutOpArgs;

/**
 * queued: stored, not handed to Zero (offline, rebuilt client, or waiting its turn on the row).
 * sending: handed to Zero by this run and not answered yet.
 */
export type OpState = 'queued' | 'sending';

export type OpEntry = {
  id: string;
  createdAt: number;
  state: OpState;
  /** Times it was handed to Zero: above 0, the server may already have it. */
  tried: number;
  /** Times it went back to queued after a failure to send; sets how long it waits. */
  retries?: number;
  /** Times Zero's own run of it failed, before anything was sent; capped. */
  clientFails?: number;
  /** Not sent before this time (ms): the backoff after a failure. */
  nextAttemptAt?: number | undefined;
  /** The stored rows its local patch changed, so a rejection can undo it. */
  applied: Applied[];
  args: OpArgs;
};

/** The local patch of an op, rebuilt from its args (a plan is a closure and cannot be stored). */
export const planOf = (args: OpArgs): Plan | null => {
  switch (args.kind) {
    case 'edit':
      return editPlan(args.channelId, args.messageId, args.content);
    case 'delete':
      return deletePlan(args.channelId, args.messageId);
    case 'react':
      return reactionPlan({
        channelId: args.channelId,
        messageId: args.messageId,
        emoji: args.emojiName,
        userId: args.userId,
        action: args.action,
      });
    case 'pin':
      return pinPlan(args.channelId, args.conversationId, args.pinned);
    default:
      return null;
  }
};

export const channelOf = (args: OpArgs): string | null =>
  'channelId' in args ? (args.channelId ?? null) : null;

/** The server row an op changes: ops on one row are sent one at a time, oldest first. */
export const rowOf = (args: OpArgs): string => {
  if (isSidebarOp(args)) return sidebarRowOf(args);
  if (members.isMemberOp(args)) return members.memberRowOf(args);
  if (shortcuts.isShortcutOp(args)) return shortcuts.shortcutRowOf(args);
  switch (args.kind) {
    case 'pin':
      return `pin:${args.conversationId}`;
    case 'bookmark':
      return `bookmark:${args.messageId}`;
    case 'read':
    case 'unread':
      return `read:${args.channelId}`;
    case 'star':
      return `star:${args.channelId}`;
    case 'close':
      return `close:${args.channelId}`;
    case 'activityRead':
      return `activity:${args.activityId}`;
    case 'activitiesRead':
      return `activities:${args.actorAction ?? ''}:${args.classification ?? ''}`;
    default:
      return args.messageId;
  }
};

/** A new record of this kind leaves nothing for the older ops on its row to do (an update does). */
export const supersedes = (args: OpArgs): boolean =>
  args.kind !== 'bookmark' || args.mode !== 'update';

/** Read the server before the first send too: a pin's or star's mutator flips what the server holds. */
export const checksServerFirst = (args: OpArgs): boolean =>
  args.kind === 'pin' || args.kind === 'star';

export function mutateOp(zero: Zero, args: OpArgs): PromiseWithServerResult {
  if (isSidebarOp(args)) return mutateSidebarOp(zero, args);
  if (members.isMemberOp(args)) return members.mutateMemberOp(zero, args);
  if (shortcuts.isShortcutOp(args)) return shortcuts.mutateShortcutOp(zero, args);
  switch (args.kind) {
    case 'edit':
      return zero.mutate(
        mutators.messages.update({ messageId: args.messageId, content: args.content }),
      );
    case 'delete':
      return zero.mutate(mutators.messages.delete({ messageId: args.messageId }));
    case 'react':
      return zero.mutate(
        mutators.messages.react({
          messageId: args.messageId,
          emojiName: args.emojiName,
          action: args.action,
          timestamp: args.timestamp,
          reactionId: args.reactionId,
          countId: args.countId,
        }),
      );
    case 'pin':
      // A toggle: sent only once the server is known not to hold `pinned` (see `serverHas`).
      return zero.mutate(mutators.conversations.togglePin({ conversationId: args.conversationId }));
    case 'bookmark': {
      const entity = { entityId: args.messageId, entityType: BookmarkEntityType.MESSAGE };
      if (args.mode === 'remove') {
        const done = args.markAsDone ? { markAsDone: true } : {};
        return zero.mutate(
          mutators.bookmark.remove({ ...entity, timestamp: args.timestamp, ...done }),
        );
      }
      if (args.mode === 'update') {
        return zero.mutate(
          mutators.bookmark.updateMetadata({
            ...entity,
            metadata: args.metadata,
            timestamp: args.timestamp,
          }),
        );
      }
      return zero.mutate(
        mutators.bookmark.add({
          ...entity,
          bookmarkId: args.bookmarkId ?? '',
          timestamp: args.timestamp,
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        }),
      );
    }
    case 'unread':
      return zero.mutate(
        mutators.channel.markChannelUnreadFrom({
          channelId: args.channelId,
          messageId: args.messageId,
          conversationId: args.conversationId,
          timestamp: args.timestamp,
        }),
      );
    case 'read':
      // No draft: the one of the moment it was made may be older than the composer's now.
      return zero.mutate(
        mutators.channel.markChannelAsViewed({
          channelId: args.channelId,
          timestamp: args.timestamp,
          ...(args.conversationId ? { conversationId: args.conversationId } : {}),
        }),
      );
    case 'star':
      // A toggle: sent only once the server is known not to hold `starred` (see `serverHas`).
      return zero.mutate(
        mutators.channel.toggleStarred({ channelId: args.channelId, updatedAt: args.timestamp }),
      );
    case 'close':
      return zero.mutate(
        mutators.channel.closeDm({ channelId: args.channelId, updatedAt: args.timestamp }),
      );
    case 'activityRead':
      return zero.mutate(mutators.activities.markAsRead({ activityId: args.activityId }));
    case 'activitiesRead':
      return zero.mutate(
        mutators.activities.markAsReadByFilter({
          timestamp: args.timestamp,
          ...(args.actorAction !== undefined ? { actorAction: args.actorAction } : {}),
          ...(args.classification !== undefined ? { classification: args.classification } : {}),
        }),
      );
  }
}

/** The part of a server message row the end-state check reads. */
// eslint-disable-next-line @typescript-eslint/naming-convention -- the column's name
export type ServerMessage = { reactions_md?: string | null };

/** The part of a server conversation or channel status row the end-state check reads. */
export type ServerRow = {
  pinned?: boolean | null;
  isStarred?: boolean | null;
  isClosed?: boolean | null;
  lastViewedAt?: number | null;
  updatedAt?: number | null;
};

/**
 * Whether the server row holds the end state of a pin or a read-position op. A missing row has
 * nothing left to change. A read position the server holds from this time on (this op, or a later
 * read elsewhere) must not be moved back: a mark-unread older than it is over too. Nor is one the
 * status changed after (a later unread elsewhere moves the position back but not `updatedAt`).
 * A mark-unread sets `updatedAt` to its own time, which is the only trace of it having landed.
 */
export function serverRowHas(row: ServerRow | undefined, args: OpArgs): boolean {
  if (!row) return true;
  switch (args.kind) {
    case 'pin':
      return (row.pinned === true) === args.pinned;
    case 'star':
      return (row.isStarred === true) === args.starred;
    case 'close':
      return row.isClosed === true;
    case 'read':
      return (row.lastViewedAt ?? 0) >= args.timestamp || (row.updatedAt ?? 0) > args.timestamp;
    case 'unread':
      return (row.lastViewedAt ?? 0) >= args.timestamp || (row.updatedAt ?? 0) >= args.timestamp;
    default:
      return false;
  }
}

/** Rejects when `work` takes longer than `ms`; the late result is dropped. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error as Error);
      },
    );
  });
}

/** How long loading a message into Zero may take before the op waits and tries again. */
export const HYDRATE_MS = 8_000;

// Zero retries a `zero` (transient) error itself, so only other errors are rejections.
export const isRejection = (error: unknown): boolean =>
  !(error && typeof error === 'object' && (error as { type?: unknown }).type === 'zero');

export const messageOf = (error: unknown): string =>
  error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);

/**
 * Zero's store is in memory, and the shared mutators read rows from it, throwing when one is not
 * loaded (a throwing client mutator is never pushed). So the rows each one reads are loaded
 * first. A reaction's mutator does not need the message there.
 */
export async function hydrateFor(zero: Zero, args: OpArgs): Promise<void> {
  const complete = { type: 'complete' } as const;
  const work = ((): Promise<unknown>[] => {
    if (isSidebarOp(args)) return sidebarReads(zero, args);
    if (members.isMemberOp(args)) return members.memberReads(zero, args);
    if (shortcuts.isShortcutOp(args)) return shortcuts.shortcutReads(zero, args);
    switch (args.kind) {
      case 'react':
        return [];
      case 'pin':
        return [
          zero.run(queries.getConversationById({ conversationId: args.conversationId }), complete),
        ];
      case 'bookmark':
        return [zero.run(queries.userBookmarks(), complete)];
      case 'read':
      case 'star':
      case 'close':
        return [zero.run(queries.getChannelUserStatus({ channelId: args.channelId }), complete)];
      case 'activityRead':
      case 'activitiesRead':
        return [zero.run(queries.userUnreadActivities(), complete)];
      case 'unread':
        return [
          zero.run(queries.getChannelUserStatus({ channelId: args.channelId }), complete),
          zero.run(queries.messagesByIds({ messageIds: [args.messageId] }), complete),
          zero.run(queries.getConversationById({ conversationId: args.conversationId }), complete),
          zero.run(queries.getChannelById({ channelId: args.channelId }), complete),
        ];
      default:
        return [zero.run(queries.messagesByIds({ messageIds: [args.messageId] }), complete)];
    }
  })();
  if (work.length > 0) await withTimeout(Promise.all(work), HYDRATE_MS);
}

/**
 * Whether the server rows of a message hold the end state of an op that may have been sent
 * before. A reaction insert is not safe to repeat (the first may have landed, and a second insert
 * fails or doubles the reaction), so the server's reactions are read first. Edit and delete are
 * safe to repeat: an edit sets the same content, and deleting a missing message counts as done.
 */
export function serverRowsHave(rows: readonly ServerMessage[], args: OpArgs): boolean {
  if (args.kind !== 'react') return false;
  const row = rows[0];
  if (!row) return false;
  const emoji = decodeURIComponent(args.emojiName);
  const has = parseReactionsMd(row.reactions_md ?? null)[emoji]?.includes(args.userId) ?? false;
  return args.action === 'add' ? has : !has;
}
